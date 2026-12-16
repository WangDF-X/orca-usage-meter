import fs from 'node:fs/promises';
import { DEFAULT_CATALOG, estimateCostUsd } from '../core/pricing.mjs';
import { parseJson } from '../core/records.mjs';
import { sessionKey } from '../core/sessions.mjs';
import { summarizePerformance } from '../core/session-performance.mjs';
import { NameDict } from '../core/table.mjs';
import { modelKey } from './opencode-db.mjs';
import { pathFor } from './paths.mjs';
import { sqliteFileKey } from './sqlite-files.mjs';
import { readTranscript } from './transcript-files.mjs';
import { buildOpenCodeContext, buildTranscriptContext, readOpenCodeContext, readTranscriptContext } from './session-context.mjs';
import { buildAntigravityContext, readAntigravityContext, readConversationBlobs } from './antigravity-source.mjs';

const TITLE_LIMIT = 16 << 20;
const PREVIEW_MAX = 20;
// Buffered or non-streaming proxies flush an entire response in milliseconds after a long wait,
// making (streamed - firstToken) reflect buffer flush time rather than token generation.
const BUFFERED_STREAM_TPS = 800;
const BUFFERED_STREAM_SHARE = 0.25;
const TURN_MARKERS = ['"task_complete"', '"turn_complete"'].map((marker) => Buffer.from(marker));
const CLAUDE_TITLE_MARKERS = ['"custom-title"', '"summary"', '"user"'].map((marker) => Buffer.from(marker));

export function createSessionDetails(platform = process.platform) {
  const paths = pathFor(platform);
  const indexes = new Map();
  const selectedTitles = new Map();
  const timing = new Map();
  const contexts = new Map();
  const modelBreakdowns = new Map();
  const remoteTiming = new Map();
  const remoteContexts = new Map();

  async function titles(files, folders, { selectedId } = {}) {
    const jobs = new Map();
    const claudeFiles = [];
    for (const { id, table } of files) {
      if (!table.length || !paths.isAbsolute(id)) continue;
      const provider = table.nameAt('provider', 0);
      if (provider === 'opencode') {
        jobs.set(id, { provider, read: () => titlesFromDb(id, ['session_v2', 'session'], 'id', selectedId) });
      } else if (provider === 'antigravity' && /\.db$/i.test(id)) {
        const file = paths.join(paths.dirname(paths.dirname(id)), 'conversation_summaries.db');
        jobs.set(file, { provider, read: () => titlesFromDb(file, ['conversation_summaries'], 'conversation_id', selectedId) });
      } else if (provider === 'claude') {
        const file = paths.join(paths.dirname(id), 'sessions-index.json');
        jobs.set(file, { provider, read: () => fileTitles(file, 'claude') });
        if (/\.jsonl(?:\.zst)?$/i.test(id)) {
          const sessionId = selectedId ?? table.nameAt('sessionId', 0);
          if (sessionId) claudeFiles.push({ file: id, sessionId });
        }
      }
    }
    const codexRoots = folders.filter(({ kind, state, path }) => kind === 'codex' && state !== 'off' && paths.isAbsolute(path));
    await Promise.all(codexRoots.map(async ({ path }) => {
      const index = paths.join(path, 'session_index.jsonl');
      jobs.set(index, { provider: 'codex', read: () => fileTitles(index, 'codex') });
      const entries = await fs.readdir(path).catch(() => []);
      const db = entries.filter((name) => /^state_\d+\.sqlite$/.test(name)).sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]))[0];
      if (db) {
        const file = paths.join(path, db);
        jobs.set(file, { provider: 'codex', read: () => titlesFromDb(file, ['threads'], 'id', selectedId) });
      }
    }));
    const results = await Promise.all([...jobs.values()].map(async ({ provider, read }) => ({ provider, rows: await read() })));
    const labels = new Map();
    for (const { provider, rows } of results) {
      if (selectedId) {
        const key = sessionKey(provider, 'local', selectedId);
        if (rows?.has(selectedId) && !labels.has(key)) labels.set(key, rows.get(selectedId));
        continue;
      }
      for (const [id, title] of rows ?? []) {
        const key = sessionKey(provider, 'local', id);
        if (!labels.has(key)) labels.set(key, title);
      }
    }
    const keepKeys = new Set(jobs.keys());
    const missingClaude = claudeFiles.filter(({ sessionId }) => !labels.has(sessionKey('claude', 'local', sessionId)));
    if (missingClaude.length) {
      const fallback = await Promise.all(missingClaude.map(async ({ file, sessionId }) => {
        keepKeys.add(file);
        const title = await fileMemo(selectedId ? selectedTitles : indexes, selectedId ? JSON.stringify([file, sessionId]) : file,
          () => transcriptKey(file), () => readClaudeTranscriptTitle(file, sessionId));
        return [sessionKey('claude', 'local', sessionId), title];
      }));
      for (const [key, title] of fallback) {
        if (title && !labels.has(key)) labels.set(key, title);
      }
    }
    if (!selectedId) for (const file of indexes.keys()) if (!keepKeys.has(file)) indexes.delete(file);
    while (selectedTitles.size > 24) selectedTitles.delete(selectedTitles.keys().next().value);
    return labels;
  }

  async function titlesFromDb(file, tables, idColumn, selectedId) {
    // A single-session read must neither scan all titles nor replace the picker's complete index.
    const key = selectedId ? JSON.stringify([file, selectedId]) : file;
    return fromDb(selectedId ? selectedTitles : indexes, key, file, (db) => {
      const titles = new Map();
      for (const table of tables) {
        const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(({ name }) => name));
        if (!columns.has(idColumn) || !columns.has('title')) continue;
        const hasPreview = table === 'conversation_summaries' && columns.has('preview');
        const title = table === 'threads' && columns.has('name')
          ? "coalesce(nullif(trim(name), ''), title)"
          : 'title';
        const sql = hasPreview
          ? `SELECT ${idColumn} AS id, ${title} AS title, preview FROM ${table}`
          : `SELECT ${idColumn} AS id, ${title} AS title FROM ${table}`;
        const rows = selectedId ? db.prepare(`${sql} WHERE ${idColumn} = ?`).iterate(selectedId) : db.prepare(sql).iterate();
        for (const row of rows) {
          if (titles.has(row.id)) continue;
          const explicit = cleanTitle(row.title);
          addTitle(titles, row.id, explicit || (hasPreview ? truncatePreview(row.preview) : ''));
        }
      }
      return titles;
    });
  }

  async function fileTitles(file, provider) {
    return fileMemo(indexes, file, async () => {
      const stats = await fs.stat(file);
      return stats.isFile() && stats.size <= TITLE_LIMIT ? `${stats.mtimeMs}:${stats.size}` : null;
    }, async () => {
      const text = await fs.readFile(file, 'utf8');
      const titles = new Map();
      if (provider === 'codex') {
        for (const line of text.split('\n')) {
          const row = parseJson(line);
          addTitle(titles, row?.id, row?.thread_name);
        }
      } else {
        const entries = parseJson(text)?.entries;
        for (const row of Array.isArray(entries) ? entries : []) addTitle(titles, row?.sessionId, row?.customTitle || row?.summary);
      }
      return titles;
    });
  }

  function addCodexTurnTokens(samples, parts) {
    const counted = new Set();
    for (const { table, rows } of parts) for (const i of rows) {
      const key = table.keys[i];
      if (!key?.startsWith('["codex","t",') || counted.has(key)) continue;
      counted.add(key);
      let turn;
      try { turn = samples.get(JSON.parse(key)[2]); } catch { continue; }
      if (turn) turn.tokens = (turn.tokens || 0) + (table.output[i] || 0);
    }
  }

  async function performance(summary, parts, files, remote = null) {
    const { provider, host, id } = summary;
    if (host !== 'local') return remotePerformance(summary, parts, remote);
    const sourceFiles = new Set(parts.map(({ table }) => files.get(table)).filter(Boolean));
    const isTurn = provider === 'codex';
    const samples = new Map();
    if (provider === 'antigravity') {
      for (const file of sourceFiles) mergeSamples(samples, file.performance);
    } else if (provider === 'opencode') {
      for (const { id: file } of sourceFiles) {
        if (!paths.isAbsolute(file)) continue;
        mergeSamples(samples, await fromDb(timing, JSON.stringify([file, id]), file, (db) => readOpenCodeTimes(db, id)));
      }
    } else if (isTurn) {
      for (const { id: file } of sourceFiles) {
        if (!paths.isAbsolute(file) || !/\.jsonl(?:\.zst)?$/i.test(file)) continue;
        mergeSamples(samples, await fileMemo(timing, file, () => transcriptKey(file), () => readCodexTimes(file)));
      }
      addCodexTurnTokens(samples, parts);
    }
    while (timing.size > 24) timing.delete(timing.keys().next().value);
    return summarizePerformance(samples.values(), isTurn ? 'turn' : 'generation');
  }

  async function context(summary, parts, files, catalog = null, remote = null) {
    const { provider, host, id } = summary;
    if (host !== 'local') return remoteContext(summary, remote, catalog);
    const pathsOfSession = new Set(parts.map(({ table }) => files.get(table)?.id).filter((file) => file && paths.isAbsolute(file)));
    const catalogVersion = catalog?.version ?? '';
    const reports = await Promise.all([...pathsOfSession].map((file) => {
      const key = JSON.stringify([file, id, catalogVersion]);
      if (provider === 'opencode') return fromDb(contexts, key, file, (db) => readOpenCodeContext(db, id, { catalog }));
      if (provider === 'antigravity') return fromDb(contexts, key, file, (db) => readAntigravityContext(db, { catalog }));
      if ((provider === 'claude' || provider === 'codex') && /\.jsonl(?:\.zst)?$/i.test(file)) {
        return fileMemo(contexts, key, () => transcriptKey(file), () => readTranscriptContext(file, provider, id, { catalog }));
      }
      return null;
    }));
    while (contexts.size > 24) contexts.delete(contexts.keys().next().value);
    // Account copies can carry the same session. Prefer the freshest snapshot and its coherent history.
    return freshestReport(reports);
  }

  function remoteCacheKey(summary, remote, catalog = null) {
    return JSON.stringify([summary.host, summary.provider, summary.id, remote.version, catalog?.version ?? '']);
  }

  function rememberRemote(cache, key, result) {
    if (!result) return result;
    cache.set(key, result);
    while (cache.size > 24) cache.delete(cache.keys().next().value);
    return result;
  }

  function remotePerformance(summary, parts, remote) {
    const { provider } = summary;
    if (!remote || remote.provider !== provider || provider === 'claude') return null;
    const key = remoteCacheKey(summary, remote);
    if (remoteTiming.has(key)) return remoteTiming.get(key);
    let result = null;
    if (provider === 'antigravity') {
      const blobs = antigravityBlobs(remote, summary.id);
      result = summarizePerformance(blobs.performance.values(), 'generation');
    } else if (provider === 'opencode') {
      const samples = new Map();
      for (const db of remote.dbs ?? []) mergeSamples(samples, openCodeTimesFromRows(db.timing ?? []));
      result = summarizePerformance(samples.values(), 'generation');
    } else if (provider === 'codex') {
      const samples = new Map();
      for (const file of remote.files ?? []) {
        for (const row of file.rows ?? []) {
          const event = row?.payload;
          if (row?.type !== 'event_msg' || !['task_complete', 'turn_complete'].includes(event?.type) || !event.turn_id || event.error) continue;
          const durationMs = event.duration_ms;
          samples.set(event.turn_id, { firstMs: event.time_to_first_token_ms, durationMs, streamMs: durationMs });
        }
      }
      addCodexTurnTokens(samples, parts);
      result = summarizePerformance(samples.values(), 'turn');
    }
    return rememberRemote(remoteTiming, key, result);
  }

  function remoteContext(summary, remote, catalog) {
    const { provider, id } = summary;
    if (!remote || remote.provider !== provider) return null;
    const key = remoteCacheKey(summary, remote, catalog);
    if (remoteContexts.has(key)) return remoteContexts.get(key);
    let result = null;
    if (provider === 'claude' || provider === 'codex') {
      const reports = (remote.files ?? []).map((file) => buildTranscriptContext(provider, id, file.rows ?? [], { catalog }));
      result = freshestReport(reports);
    } else if (provider === 'opencode') {
      const reports = (remote.dbs ?? []).map((db) => {
        const parts = new Map(Object.entries(db.parts ?? {}));
        return buildOpenCodeContext(id, {
          v2: Boolean(db.v2),
          rows: db.rows ?? [],
          baseline: db.baseline ?? null,
          getParts: (messageId) => parts.get(messageId) ?? null,
        }, { catalog });
      });
      result = freshestReport(reports);
    } else if (provider === 'antigravity') {
      result = buildAntigravityContext({
        generations: remote.gens ?? [],
        steps: remote.steps ?? [],
        hasStepType: Boolean(remote.hasStepType),
        hasStatus: Boolean(remote.hasStatus),
      }, { catalog });
    }
    return rememberRemote(remoteContexts, key, result);
  }

  function antigravityBlobs(remote, sessionId) {
    return readConversationBlobs({
      metadata: remote.metadata ?? null,
      gens: remote.gens ?? [],
      steps: (remote.steps ?? []).filter((step) => step.metadata).map((step) => step.metadata),
      mtime: remote.time ?? NaN,
    }, { names: new NameDict(), platform: 'linux', host: remote.host ?? 'ssh', sessionId });
  }

  async function models(summary, parts, files, catalog = DEFAULT_CATALOG) {
    const { provider, host, id } = summary;
    if (host !== 'local' || provider !== 'opencode') return null;
    const pathsOfSession = new Set(parts.map(({ table }) => files.get(table)?.id).filter((file) => file && paths.isAbsolute(file)));
    if (!pathsOfSession.size) return null;
    const lists = await Promise.all([...pathsOfSession].map((file) =>
      fromDb(modelBreakdowns, JSON.stringify([file, id]), file, (db) => readOpenCodeModelRows(db, id)),
    ));
    while (modelBreakdowns.size > 24) modelBreakdowns.delete(modelBreakdowns.keys().next().value);
    const unique = new Map();
    for (const rows of lists) {
      for (const row of rows ?? []) {
        const prev = unique.get(row.id);
        if (!prev || row.ms < prev.ms) unique.set(row.id, row);
      }
    }
    if (!unique.size) return null;
    const buckets = new Map();
    for (const row of unique.values()) {
      const key = JSON.stringify([row.provider, row.model]);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { model: row.model, provider: row.provider, total: 0, costUsd: null, hasUnpriced: false };
        buckets.set(key, bucket);
      }
      const tokens = row.input + row.output + row.cacheRead;
      bucket.total += tokens;
      const cost = estimateCostUsd({
        model: modelKey(row.provider || undefined, row.model || undefined),
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        cacheWrite1h: 0,
      }, catalog ?? DEFAULT_CATALOG);
      if (cost === null) bucket.hasUnpriced = true;
      else bucket.costUsd = (bucket.costUsd ?? 0) + cost;
    }
    return [...buckets.values()].sort((a, b) => b.total - a.total || a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider));
  }

  return { titles, performance, context, models };
}

function cleanTitle(title) {
  if (typeof title !== 'string') return '';
  return title.trim().replace(/\s+/g, ' ').slice(0, 200);
}

function truncatePreview(text) {
  const clean = cleanTitle(text);
  if (clean.length <= PREVIEW_MAX) return clean;
  return `${clean.slice(0, PREVIEW_MAX - 1).trimEnd()}…`;
}

function addTitle(titles, id, title) {
  if (typeof id !== 'string' || !id) return;
  const clean = cleanTitle(title);
  if (clean) titles.set(id, clean);
}

async function readClaudeTranscriptTitle(path, sessionId) {
  let customTitle = '';
  let summary = '';
  let firstPrompt = '';
  const result = await readTranscript({
    fs,
    file: { path, compressed: /\.zst$/i.test(path) },
    markers: CLAUDE_TITLE_MARKERS,
    open: () => ({
      push(text) {
        for (const line of text.split('\n')) {
          const row = parseJson(line);
          if (!row) continue;
          if (row.sessionId && row.sessionId !== sessionId) continue;
          if (row.type === 'custom-title') {
            const title = cleanTitle(row.customTitle);
            if (title) customTitle = title;
          } else if (row.type === 'summary') {
            const title = cleanTitle(row.summary);
            if (title) summary = title;
          } else if (!firstPrompt && row.type === 'user' && !row.isMeta && !row.isCompactSummary && !row.isVisibleInTranscriptOnly && !row.isSidechain) {
            const prompt = claudePromptText(row.message?.content);
            if (prompt) firstPrompt = truncatePreview(prompt);
          }
        }
      },
    }),
  });
  return result.status === 'read' && !result.error ? (customTitle || summary || firstPrompt || null) : null;
}

function claudePromptText(content) {
  if (typeof content === 'string') return cleanTitle(content);
  if (!Array.isArray(content) || content.some((block) => block?.type === 'tool_result')) return '';
  for (const block of content) {
    if (block?.type === 'text') {
      const text = cleanTitle(block.text);
      if (text) return text;
    }
  }
  return '';
}

function mergeSamples(into, from) {
  for (const [id, row] of from ?? []) if (!into.has(id)) into.set(id, { ...row });
}

function freshestReport(reports) {
  return reports.filter(Boolean).sort((a, b) => b.latest.at - a.latest.at || b.turns.length - a.turns.length)[0] ?? null;
}

function fromDb(cache, key, file, read) {
  return fileMemo(cache, key, () => sqliteFileKey({ fs, path: file }), async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 200; PRAGMA trusted_schema = OFF');
      return read(db);
    } finally {
      db.close();
    }
  });
}

async function transcriptKey(file) {
  const stats = await fs.stat(file);
  return stats.isFile() ? `${stats.mtimeMs}:${stats.size}` : null;
}

async function fileMemo(cache, key, stat, read) {
  try {
    const version = await stat();
    if (version === null) {
      cache.delete(key);
      return null;
    }
    let entry = cache.get(key);
    if (entry?.version !== version) {
      entry = { version, result: Promise.resolve().then(read) };
      cache.set(key, entry);
    }
    return await entry.result;
  } catch {
    cache.delete(key);
    return null;
  }
}

function readOpenCodeModelRows(db, sessionId) {
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all().map(({ name }) => name));
  const v2 = tables.has('session_message') && tables.has('session_v2');
  if (!v2 && !(tables.has('message') && tables.has('session'))) return [];
  const source = v2
    ? `session_message AS m JOIN session_v2 AS s ON s.id = m.session_id
       WHERE m.type = 'assistant' AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)`
    : "message AS m WHERE json_extract(m.data, '$.role') = 'assistant'";
  const sql = `
    SELECT m.id, m.time_created AS ms,
           json_extract(m.data, '${v2 ? '$.model.id' : '$.modelID'}') AS modelId,
           json_extract(m.data, '${v2 ? '$.model.providerID' : '$.providerID'}') AS providerId,
           json_extract(m.data, '$.tokens.input') AS input,
           json_extract(m.data, '$.tokens.output') AS output,
           json_extract(m.data, '$.tokens.reasoning') AS reasoning,
           json_extract(m.data, '$.tokens.cache.read') AS cacheRead,
           json_extract(m.data, '$.tokens.cache.write') AS cacheWrite
    FROM ${source} AND m.session_id = ?
  `;
  const floor = Date.UTC(2020, 0, 1);
  const ceiling = Date.UTC(new Date().getUTCFullYear() + 2, 0, 1);
  const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const out = [];
  for (const row of db.prepare(sql).iterate(sessionId)) {
    if (row.input === null && row.output === null && row.reasoning === null && row.cacheRead === null && row.cacheWrite === null) continue;
    if (!Number.isFinite(row.ms) || row.ms < floor || row.ms >= ceiling) continue;
    const model = typeof row.modelId === 'string' && row.modelId.trim() ? row.modelId.trim() : 'unknown';
    const provider = typeof row.providerId === 'string' ? row.providerId.trim() : '';
    out.push({
      id: row.id,
      ms: row.ms,
      model,
      provider,
      input: count(row.input),
      output: count(row.output) + count(row.reasoning),
      cacheRead: count(row.cacheRead),
      cacheWrite: count(row.cacheWrite),
    });
  }
  return out;
}

export function openCodeTimesFromRows(rows) {
  const samples = new Map();
  for (const row of rows ?? []) {
    if (!Number.isFinite(row.started) || !Number.isFinite(row.completed) || row.completed <= row.started || !Number.isFinite(row.output)) continue;
    const measuredFirst = Number.isFinite(row.first) && row.first > row.started && row.first <= row.completed;
    const ended = Number.isFinite(row.streamed) && row.streamed <= row.completed ? row.streamed : null;
    const tokens = row.output + (Number.isFinite(row.reasoning) ? row.reasoning : 0);
    let streamMs = null;
    if (measuredFirst && ended !== null && ended >= row.first) {
      const rawStream = ended - row.first;
      const genMs = ended - row.started;
      const buffered = rawStream === 0 || (tokens > 0 && rawStream < genMs * BUFFERED_STREAM_SHARE && (tokens * 1000) / rawStream > BUFFERED_STREAM_TPS);
      streamMs = buffered ? genMs : rawStream;
    }
    samples.set(row.id, {
      firstMs: measuredFirst ? row.first - row.started : null,
      durationMs: row.completed - row.started,
      streamMs,
      tokens,
    });
  }
  return samples;
}

function readOpenCodeTimes(db, sessionId) {
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all().map(({ name }) => name));
  const source = tables.has('session_message') && tables.has('session_v2')
    ? `session_message AS m JOIN session_v2 AS s ON s.id = m.session_id
       WHERE m.type = 'assistant' AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)`
    : tables.has('message') && tables.has('session')
      ? "message AS m WHERE json_extract(m.data, '$.role') = 'assistant'"
      : null;
  if (!source) return new Map();
  const sql = `
    SELECT m.id, m.time_created AS started,
           json_extract(m.data, '$.time.firstToken') AS first,
           json_extract(m.data, '$.time.streamed') AS streamed,
           json_extract(m.data, '$.time.completed') AS completed,
           json_extract(m.data, '$.tokens.output') AS output,
           json_extract(m.data, '$.tokens.reasoning') AS reasoning
    FROM ${source} AND m.session_id = ?
      AND json_extract(m.data, '$.error') IS NULL
    ORDER BY m.time_created
  `;
  return openCodeTimesFromRows(db.prepare(sql).iterate(sessionId));
}

async function readCodexTimes(path) {
  const samples = new Map();
  const result = await readTranscript({
    fs,
    file: { path, compressed: /\.zst$/i.test(path) },
    markers: TURN_MARKERS,
    open: () => ({
      push(text) {
        for (const line of text.split('\n')) {
          const row = parseJson(line);
          const event = row?.payload;
          if (row?.type !== 'event_msg' || !['task_complete', 'turn_complete'].includes(event?.type) || !event.turn_id || event.error) continue;
          const durationMs = event.duration_ms;
          samples.set(event.turn_id, { firstMs: event.time_to_first_token_ms, durationMs, streamMs: durationMs });
        }
      },
    }),
  });
  return result.status === 'read' && !result.error ? samples : null;
}
