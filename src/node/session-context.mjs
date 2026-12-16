import fs from 'node:fs/promises';
import { createClaudeEvents, createCodexEvents } from '../core/context-events.mjs';
import { catalogContextWindow, resolveModelContextWindow } from '../core/model-context.mjs';
import { parseJson } from '../core/records.mjs';
import { apportion, createContextComposition, createContextTimeline } from '../core/session-context.mjs';
import { modelKey } from './opencode-db.mjs';
import { readTranscript } from './transcript-files.mjs';

const MARKERS = {
  codex: ['"session_meta"', '"turn_context"', '"task_started"', '"turn_started"', '"token_count"', '"response_item"', '"compacted"'],
  claude: ['"user"', '"assistant"', '"attachment"', '"compact_boundary"'],
};

export function createTranscriptContext(provider, id, { catalog = null } = {}) {
  const timeline = createContextTimeline();
  const history = createContextComposition();
  const isCodex = provider === 'codex';
  const events = isCodex ? createCodexEvents(id) : createClaudeEvents();
  let turnId;
  let windowSize;
  let basePrompt;
  let latestPromptTokens = 0;
  // Codex can log a tool call's output before the token_count of the request that emitted the call.
  // Defer outputs for calls emitted since the previous request so they attribute to the next request.
  const pendingCalls = new Set();
  let deferredArrivals = [];

  function push(row) {
    if (!row) return;
    if (isCodex) {
      const event = row.payload;
      if (row.type === 'session_meta' && event && Object.hasOwn(event, 'base_instructions')) {
        const base = event.base_instructions ?? {};
        if (typeof base.text === 'string') {
          basePrompt = {
            tokens: textTokens(Buffer.byteLength(base.text)),
            model: base.provenance?.type === 'model' ? base.provenance.model : null,
            custom: base.provenance?.type === 'custom',
          };
        } else if (Number.isFinite(base.tokens)) {
          basePrompt = { tokens: base.tokens, model: typeof base.model === 'string' ? base.model : null, custom: base.custom === true };
        } else basePrompt = null;
      }
      const start = row.type === 'event_msg' && ['task_started', 'turn_started'].includes(event?.type);
      if ((start || row.type === 'turn_context') && event?.turn_id && event.turn_id !== turnId) {
        turnId = event.turn_id;
        windowSize = null;
        timeline.start(turnId);
      }
      if (start) windowSize = event.model_context_window ?? windowSize;
    } else {
      if ((row.sessionId && row.sessionId !== id) || row.isSidechain) return;
      if (isClaudePrompt(row)) timeline.start(row.uuid || Symbol());
    }
    for (const event of events(row)) {
      if (event.t === 'reset') {
        timeline.compact();
        history.compact();
        pendingCalls.clear();
        deferredArrivals = [];
      } else if (event.t === 'call' && event.id) {
        pendingCalls.add(event.id);
      } else if (event.t === 'arrival') {
        if (event.callId && pendingCalls.delete(event.callId)) deferredArrivals.push(event);
        else history.add(event.bucket, event.chars);
      } else if (event.t === 'request') {
        const { input, cacheRead, cacheWrite } = event.usage;
        // Codex's input_tokens is the full prompt, including cached tokens.
        const tokens = isCodex ? row.payload.info.last_token_usage.input_tokens : input + cacheRead + cacheWrite;
        const limit = isCodex
          ? (catalogContextWindow(event.model, catalog) ?? row.payload.info.model_context_window ?? windowSize)
          : resolveModelContextWindow(event.model, catalog, { tokens });
        if (!timeline.request(Date.parse(event.ts), tokens, limit)) continue;
        if (isCodex) {
          // Keep the recorded base prompt outside the rolling history so it counts once per request.
          // A stored model prompt is not evidence of what was sent after switching models.
          const model = event.model === 'codex' ? null : event.model;
          if (basePrompt && !basePrompt.custom) basePrompt.model ??= model;
          latestPromptTokens = basePrompt && basePrompt.tokens < tokens && (!basePrompt.model || !model || basePrompt.model === model)
            ? basePrompt.tokens : 0;
        }
        history.request(tokens - latestPromptTokens, event.usage.output);
        for (const deferred of deferredArrivals) history.add(deferred.bucket, deferred.chars);
        deferredArrivals = [];
        pendingCalls.clear();
      }
    }
  }

  function result() {
    const composition = history.result();
    if (latestPromptTokens) composition.startup = latestPromptTokens;
    return timeline.result(composition);
  }

  return { push, result };
}

export function buildTranscriptContext(provider, id, rows, { catalog = null } = {}) {
  const builder = createTranscriptContext(provider, id, { catalog });
  for (const row of rows) builder.push(row);
  return builder.result();
}

export async function readTranscriptContext(path, provider, id, { catalog = null } = {}) {
  const builder = createTranscriptContext(provider, id, { catalog });
  const markers = MARKERS[provider].map((value) => Buffer.from(value));
  const result = await readTranscript({
    fs,
    file: { path, compressed: /\.zst$/i.test(path) },
    markers,
    open: () => ({
      push(text) {
        for (const line of text.split('\n')) {
          const row = parseJson(line);
          if (row) builder.push(row);
        }
      },
    }),
  });
  if (result.status !== 'read' || result.error) return null;
  return builder.result();
}

function isClaudePrompt(row) {
  if (typeof row.isPrompt === 'boolean') return row.isPrompt;
  if (row.type !== 'user' || row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly) return false;
  const content = row.message?.content;
  return typeof content === 'string' ? Boolean(content.trim()) : Array.isArray(content)
    && content.some((block) => block?.type === 'text' || block?.type === 'image' || block?.type === 'document')
    && !content.some((block) => block?.type === 'tool_result');
}

export function buildOpenCodeContext(id, { v2, rows, baseline = null, getParts = null }, { catalog = null } = {}) {
  const timeline = createContextTimeline();
  const empty = { messages: 0, replies: 0, injected: 0, tools: 0, compaction: 0 };
  let sizes = { ...empty };
  let delta = { ...empty };
  let baselineApplied = false;
  let supersededNotices = 0;
  let customSystem = 0;
  let prevCustomSystem = 0;
  let prevTokens = null;
  let resident = null;
  let latestComposition = null;
  const addSize = (bucket, bytes) => {
    if (!bytes) return;
    sizes[bucket] += bytes;
    delta[bucket] += bytes;
  };
  for (const row of rows) {
    if (row.role === 'user') {
      if (row.owned && !row.generated) timeline.start(row.id);
      if (v2) addSize('messages', row.textBytes ?? 0);
      else {
        const content = getParts ? getParts(row.id) : null;
        if (!row.generated) {
          addSize('messages', content?.text ?? 0);
          customSystem = row.textBytes ?? 0;
        }
        addSize('injected', content?.synthetic ?? 0);
      }
    } else if (row.role === 'system' || row.role === 'synthetic') {
      addSize('injected', row.textBytes ?? 0);
      if (baseline && row.notice === 'instructions' && row.seq < baseline.epoch) {
        supersededNotices += row.textBytes ?? 0;
      }
    } else if ((row.role === 'compaction' && row.status === 'completed') ||
               (!v2 && row.role === 'assistant' && row.summary && row.completed && !row.failed)) {
      if (row.owned) timeline.compact();
      const summary = v2 ? row.textBytes : getParts?.(row.id)?.text;
      sizes = { ...empty, compaction: summary ?? 0 };
      delta = { ...empty };
      supersededNotices = 0;
      customSystem = 0;
      prevCustomSystem = 0;
      prevTokens = null;
      resident = null;
      baselineApplied = false;
    } else if (row.role === 'assistant' && !row.failed && (v2 || !row.summary)) {
      const tokens = (row.input ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0);
      const limit = row.modelId
        ? (resolveModelContextWindow(modelKey(row.providerId, row.modelId), catalog, { tokens }) ?? resolveModelContextWindow(row.modelId, catalog, { tokens }))
        : null;
      if (row.owned && row.input !== null && timeline.request(row.at, tokens, limit)) {
        const fullSizes = { ...sizes, injected: sizes.injected + customSystem };
        const hasBaseline = Boolean(baseline && row.seq >= baseline.epoch);
        if (hasBaseline) {
          fullSizes.injected += baseline.injected - supersededNotices;
          fullSizes.instructionFiles = baseline.instructionFiles;
          fullSizes.toolCatalog = baseline.toolCatalog;
        }
        if (prevTokens === null || !resident) {
          resident = estimateOpenCodeComposition({ tokens, sizes: fullSizes });
          baselineApplied = hasBaseline;
        } else if (tokens < prevTokens) {
          const scaled = scaleComposition(resident, tokens);
          const fresh = estimateOpenCodeComposition({ tokens, sizes: fullSizes });
          resident = fresh && (fresh.unattributed ?? 0) < (scaled?.unattributed ?? Infinity) ? fresh : scaled;
          baselineApplied = hasBaseline;
        } else {
          const gain = tokens - prevTokens;
          if (gain > 0) {
            const step = { ...delta };
            if (customSystem > prevCustomSystem) step.injected += customSystem - prevCustomSystem;
            if (hasBaseline && !baselineApplied) {
              step.injected += Math.max(0, baseline.injected - supersededNotices);
              step.instructionFiles = baseline.instructionFiles;
              step.toolCatalog = baseline.toolCatalog;
              baselineApplied = true;
            }
            const buckets = Object.keys(step).filter((key) => step[key] > 0);
            if (buckets.length > 0) {
              const shares = apportion(gain, buckets.map((key) => step[key]));
              buckets.forEach((key, i) => {
                if (shares[i] > 0) resident[key] = (resident[key] ?? 0) + shares[i];
              });
            } else {
              resident.unattributed = (resident.unattributed ?? 0) + gain;
            }
          }
        }
        latestComposition = resident ? { ...resident } : null;
        prevTokens = tokens;
        prevCustomSystem = customSystem;
        delta = { ...empty };
      }
      // Output and tool results from this step can only appear in later requests.
      const content = getParts ? getParts(row.id) : null;
      addSize('replies', content?.text ?? 0);
      addSize('tools', content?.tools ?? 0);
    }
  }
  return timeline.result(latestComposition);
}

export function readOpenCodeContext(db, id, { catalog = null } = {}) {
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all().map(({ name }) => name));
  const v2 = tables.has('session_message') && tables.has('session_v2');
  if (!v2 && !tables.has('message')) return null;
  const source = v2 ? 'session_message AS m JOIN session_v2 AS s ON s.id = m.session_id' : 'message AS m';
  const role = v2 ? 'm.type' : "json_extract(m.data, '$.role')";
  // Copied history can still be in the prompt, but its requests belong to the parent session.
  const owned = v2 ? '(s.fork_session_id IS NULL OR m.time_created >= s.time_created)' : '1';
  const columns = v2 ? db.prepare("SELECT name FROM pragma_table_info('session_message')").all() : [];
  const hasSeq = columns.some(({ name }) => name === 'seq');
  const order = hasSeq ? 'm.seq, m.id' : 'm.time_created, m.id';
  // Legacy OpenCode represents its compaction trigger and automatic continuation as user messages.
  const generatedPrompt = !v2 && tables.has('part') ? `EXISTS (
      SELECT 1 FROM part AS p WHERE p.message_id = m.id AND p.session_id = m.session_id
      AND (json_extract(p.data, '$.type') = 'compaction' OR json_extract(p.data, '$.metadata.compaction_continue') = 1)
    )` : '0';
  const userFilesBytes = `coalesce((SELECT sum(CASE WHEN json_extract(f.value, '$.mime') LIKE 'image/%' THEN 6000
      ELSE coalesce(length(CAST(json_extract(f.value, '$.data') AS BLOB)), 0) END)
    FROM json_each(m.data, '$.files') AS f WHERE f.type = 'object'), 0)`;
  const textBytes = v2
    ? `CASE WHEN m.type = 'compaction' THEN ${openCodeBytes('m.data', '$.summary')}
            WHEN m.type = 'user' THEN coalesce(${openCodeBytes('m.data', '$.text')}, 0) + ${userFilesBytes}
            WHEN m.type <> 'assistant' THEN ${openCodeBytes('m.data', '$.text')} END`
    : openCodeBytes('m.data', '$.system');
  const rows = db.prepare(`
    SELECT m.id, m.time_created AS at, ${role} AS role, ${owned} AS owned, ${textBytes} AS textBytes,
           ${hasSeq ? 'm.seq' : 'NULL'} AS seq,
           CASE WHEN ${role} = 'system' THEN json_extract(m.data, '$.metadata.notice') END AS notice,
           CASE WHEN ${role} = 'user' THEN ${generatedPrompt} ELSE 0 END AS generated,
           json_extract(m.data, '$.status') AS status,
           json_extract(m.data, '$.summary') = 1 AS summary,
           json_extract(m.data, '$.time.completed') AS completed,
           json_extract(m.data, '$.error') IS NOT NULL AS failed,
           json_extract(m.data, '$.tokens.input') AS input,
           json_extract(m.data, '$.tokens.cache.read') AS cacheRead,
           json_extract(m.data, '$.tokens.cache.write') AS cacheWrite,
           json_extract(m.data, '${v2 ? '$.model.id' : '$.modelID'}') AS modelId,
           json_extract(m.data, '${v2 ? '$.model.providerID' : '$.providerID'}') AS providerId
    FROM ${source} WHERE m.session_id = ?
    AND ${role} IN ('user', 'assistant', 'compaction', 'system', 'synthetic')
    ORDER BY ${order}
  `).iterate(id);
  const parts = openCodePartSizes(db, tables, v2);
  const hasInstructions = hasSeq && tables.has('instruction_state') && tables.has('instruction_blob');
  // Read the baseline while the message query holds the same SQLite read snapshot.
  const baseline = hasInstructions ? readOpenCodeInstructions(db, id) : null;
  const getParts = parts ? (messageId) => parts.get({ $message: messageId, $session: id }) : null;
  return buildOpenCodeContext(id, { v2, rows, baseline, getParts }, { catalog });
}

const openCodeBytes = (column, path) => `length(CAST(json_extract(${column}, '${path}') AS BLOB))`;

function readOpenCodeInstructions(db, id) {
  // The initial values were sent in this epoch; current_values can include updates after the request.
  // Count only the stored text that OpenCode puts into the prompt, without exposing the text itself.
  return db.prepare(`
    SELECT s.epoch_start AS epoch,
           total(CASE WHEN v.key IN ('core/instructions', 'core/cwd-instructions') AND node.key = 'content'
                      THEN length(CAST(node.atom AS BLOB)) END) AS instructionFiles,
           total(CASE WHEN v.key = 'core/codemode' AND node.key = 'line' AND node.path LIKE '$.namespaces[%].entries[%]'
                      THEN length(CAST(node.atom AS BLOB)) END) AS toolCatalog,
           total(CASE WHEN (v.key = 'core/agent' AND node.fullkey = '$.active')
                        OR (v.key = 'core/environment' AND node.fullkey = '$')
                        OR (v.key = 'core/date' AND node.fullkey = '$')
                        OR (v.key = 'core/skill-guidance' AND node.type = 'text')
                        OR (v.key NOT IN ('core/instructions', 'core/cwd-instructions', 'core/codemode', 'core/agent', 'core/environment', 'core/date', 'core/skill-guidance') AND node.fullkey = '$')
                      THEN length(CAST(node.atom AS BLOB)) END) AS injected
    FROM instruction_state AS s
    LEFT JOIN json_each(CASE WHEN json_valid(s.initial_values) THEN s.initial_values END) AS v
    LEFT JOIN instruction_blob AS b ON b.hash = v.value
    LEFT JOIN json_tree(CASE WHEN json_valid(b.value) THEN b.value END) AS node ON node.type = 'text'
    WHERE s.session_id = ?
    GROUP BY s.epoch_start
  `).get(id) ?? null;
}

function openCodePartSizes(db, tables, v2) {
  if (!v2 && !tables.has('part')) return null;
  const inline = `SELECT c.value AS data, json_extract(c.value, '$.type') AS type
    FROM session_message AS m, json_each(m.data, '$.content') AS c
    WHERE m.id = $message AND m.session_id = $session AND c.type = 'object'`;
  const stored = tables.has('session_part') ? `UNION ALL SELECT data, type FROM session_part
    WHERE message_id = $message AND session_id = $session` : '';
  const source = v2 ? `${inline} ${stored}` : `SELECT data, json_extract(data, '$.type') AS type
    FROM part WHERE message_id = $message AND session_id = $session`;
  const text = openCodeBytes('p.data', '$.text');
  const output = openCodeBytes('p.data', '$.state.output');
  const toolInput = openCodeBytes('p.data', '$.state.input');
  const toolError = openCodeBytes('p.data', '$.state.error');
  const toolText = v2 ? `coalesce((SELECT sum(${openCodeBytes('c.value', '$.text')})
    FROM json_each(p.data, '$.state.content') AS c WHERE c.type = 'object'), ${output})` : output;
  return db.prepare(`
    SELECT total(CASE WHEN type = 'text' AND NOT synthetic AND NOT ignored THEN ${text} END) AS text,
           total(CASE WHEN type = 'text' AND synthetic AND NOT ignored THEN ${text} END) AS synthetic,
           total(CASE WHEN type = 'tool' AND json_extract(p.data, '$.state.status') = 'completed'
                      THEN coalesce(${toolText}, 0) + coalesce(${toolInput}, 0)
                      WHEN type = 'tool' AND json_extract(p.data, '$.state.status') = 'error'
                      THEN coalesce(${toolError}, 0) + coalesce(${toolInput}, 0) END) AS tools
    FROM (SELECT *, coalesce(json_extract(data, '$.synthetic'), 0) AS synthetic,
                    coalesce(json_extract(data, '$.ignored'), 0) AS ignored FROM (${source})) AS p
  `);
}

function estimateOpenCodeComposition({ tokens, sizes }) {
  const buckets = Object.keys(sizes);
  const weights = Object.values(sizes);
  // Only attribute an approximate budget for the content we can see; the recorded total includes hidden input.
  const visible = Math.min(tokens, textTokens(weights.reduce((sum, size) => sum + size, 0)));
  if (!visible) return null;
  const counts = apportion(visible, weights);
  return { ...Object.fromEntries(buckets.map((key, i) => [key, counts[i]]).filter(([, count]) => count > 0)), unattributed: tokens - visible };
}

function scaleComposition(composition, tokens) {
  const entries = Object.entries(composition ?? {}).filter(([, count]) => count > 0);
  if (!entries.length || tokens <= 0) return null;
  const counts = apportion(tokens, entries.map(([, count]) => count));
  return Object.fromEntries(entries.map(([key], i) => [key, counts[i]]).filter(([, count]) => count > 0));
}

function textTokens(bytes) {
  return Math.round(bytes / 4);
}
