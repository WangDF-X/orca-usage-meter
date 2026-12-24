// Usage source for one SSH host. Runs the user's own `ssh` (key or agent auth only; BatchMode
// never prompts), lists the host's transcripts, and pulls only new marker lines from files that
// changed. Per-file parser state is cached on disk, so later scans move a few KB.
import { spawn as nodeSpawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createClaudeParser, createCodexParser } from '../core/records.mjs';
import { createRecordStore } from '../core/record-store.mjs';
import { sessionKey } from '../core/sessions.mjs';
import { NameDict } from '../core/table.mjs';
import { LIST_SCRIPT, createReadParser, parseAntigravityListing, parseListing, parseOpencodeListing, parseTitles, readScript } from './ssh-script.mjs';
import { detailScript, parseDetailOutput, parseTitleOutput, titleScript } from './ssh-detail.mjs';
import { createAntigravitySshParser } from './ssh-antigravity.mjs';
import { createOpencodeSshParser } from './ssh-opencode.mjs';

const CACHE_VERSION = 5;
const TITLE_RETRY_MS = 5 * 60_000;
// Version 3 held parser states as packed rows; the parsers convert them when restored. Codex entries from
// versions before 5 are read again: their keys predate turn-based identity.
const LEGACY_CACHE_VERSIONS = new Set([3, 4]);
const SAVE_EVERY_MS = 30_000;

export function sshArgs(host, { port } = {}) {
  const portArgs = port !== undefined ? ['-p', String(port)] : [];
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=8',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'Compression=yes',
    ...portArgs,
    '-T',
    '--',
    host,
    'sh -s',
  ];
}

export function createSshSource({
  host,
  // What the panel shows instead of the address; defaults to the host.
  name,
  cacheFile,
  port,
  spawn = nodeSpawn,
  command = (h) => ['ssh', sshArgs(h, { port })],
  env = process.env,
  fs = fsp,
  now = () => Date.now(),
  idleTimeoutMs = 60_000,
  // Reading can go quiet while the remote greps a large file; give it longer before giving up.
  readIdleTimeoutMs = 300_000,
  minIntervalMs = 120_000,
} = {}) {
  // A host is an ssh_config alias or [user@]host[:port-less]; no spaces or shell characters, and
  // never an option ('-...'). It is passed as its own argv entry after '--' either way.
  if (typeof host !== 'string' || !/^[A-Za-z0-9_.%+\[\]:-]+(@[A-Za-z0-9_.%+\[\]:-]+)?$/.test(host) || host.startsWith('-')) {
    throw new Error(`invalid SSH host: ${host}`);
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`invalid SSH port: ${port}`);
  }
  const label = typeof name === 'string' && name.trim() ? name.trim() : host;
  const id = `ssh:${label}`;
  // ssh's own messages can include the address; show the name instead.
  const hide = (msg) => (label === host ? msg : String(msg).split(host).join(label));
  let files = new Map(); // path -> { key, offset, kind, ctx, state, parser }
  let sessionTitles = new Map(); // `provider\0sessionId` -> title from Codex/OpenCode indexes
  const fallbackTitles = new Map(); // `provider\0sessionId` -> resolved Codex threads / Claude transcript title
  const titleMisses = new Map(); // `provider\0sessionId` -> { version, at } for empty fallback lookups
  // This host's tables share a dictionary; `records` is their merge (the worker merges `sources`).
  const names = new NameDict();
  const store = createRecordStore({ names });
  let loaded = false;
  let inFlight = null;
  let last = null; // { at, result }
  const detailCache = new Map(); // `provider\0sessionId` -> { version, promise }
  let status = { id, kind: 'ssh', label, state: 'loading', files: 0, records: 0, lastScanAt: null, ms: 0 };
  let dirty = false;
  let lastSave = 0;
  let saveTimer = null;
  let closed = false;
  let child = null;
  // Ends the running exec at once (used by close, so it never waits for the process to exit).
  let abortExec = null;

  function scan({ force = false } = {}) {
    if (closed) return Promise.resolve({ records: [], status, changed: false });
    if (inFlight) return inFlight;
    if (!force && last && now() - last.at < minIntervalMs) return Promise.resolve(last.result);
    inFlight = run(force).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function run(force = false) {
    const started = now();
    if (!loaded) {
      loaded = true;
      await loadCache();
    }
    status = { ...status, state: last ? status.state : 'loading' };
    try {
      const listingText = (await exec(LIST_SCRIPT)).stdout;
      const listing = parseListing(listingText);
      if (!listing) throw new Error('the host stopped before listing every transcript');
      // Listing carries Codex session_index titles; keep OpenCode titles fetched by the read script.
      for (const key of [...sessionTitles.keys()]) if (key.startsWith('codex\u0000')) sessionTitles.delete(key);
      for (const [key, title] of parseTitles(listingText)) sessionTitles.set(key, title);
      const opencodeListing = parseOpencodeListing(listingText);
      const antigravityListing = parseAntigravityListing(listingText);
      // Invalidate cached Antigravity entries that predate cross-session response keys once.
      for (const file of antigravityListing) file.key = 'response-v2:' + file.key;
      const seen = new Set();
      const jobs = [];
      for (const file of [...listing, ...opencodeListing, ...antigravityListing]) {
        seen.add(file.path);
        const entry = files.get(file.path);
        if (entry && entry.key === file.key && !(force && (file.kind === 'opencode' || file.kind === 'antigravity'))) continue;
        if (file.kind === 'opencode' || file.kind === 'antigravity') {
          // SQLite databases grow their -wal file and are queried whole (OpenCode incrementally
          // from its cursor) rather than read from a byte offset. Refresh starts over.
          let target = entry && entry.kind === file.kind && (file.kind === 'antigravity' || !force) ? entry : null;
          if (!target) {
            target = freshEntry(file);
            files.set(file.path, target);
          }
          if (!target.parser) ensureParser(target);
          target.pendingKey = file.key;
          jobs.push({ path: file.path, kind: file.kind, offset: target.offset, size: 0 });
          continue;
        }
        // Same rule as the local scanner: a grown file is read from its stored offset; anything
        // else (new, shrunk, rewritten) is read from the start with a fresh parser.
        // A tail needs the entry's parser now: lines arrive before collect() would build it.
        const tail = entry && entry.kind === file.kind && file.size >= entry.offset && grew(entry.key, file.key) && ensureParser(entry);
        const target = tail ? entry : freshEntry(file);
        if (!tail) files.set(file.path, target);
        target.pendingKey = file.key;
        jobs.push({ path: file.path, kind: file.kind, offset: target.offset, size: file.size });
      }
      let changed = false;
      for (const p of [...files.keys()]) {
        if (!seen.has(p)) {
          files.delete(p);
          changed = true;
        }
      }
      if (jobs.length) {
        changed = true;
        await readFiles(jobs);
      }
      if (changed && !closed) markDirty();
      const { sources, records, rows } = collect();
      status = { id, kind: 'ssh', label, state: 'ok', files: listing.length + opencodeListing.length + antigravityListing.length, records: rows, lastScanAt: new Date(now()).toISOString(), ms: now() - started };
      const result = { records, sources, status, changed, titles: titleMap() };
      last = { at: now(), result };
      return result;
    } catch (error) {
      // A file whose read didn't finish may have pushed some lines without advancing its offset.
      // Start it over so nothing is counted twice. OpenCode rows are keyed and replace in place, so
      // a partial read can simply retry from the old cursor.
      for (const [p, e] of files) {
        if (!('pendingKey' in e)) continue;
        if (e.kind === 'opencode' || e.kind === 'antigravity') {
          e.parser?.discard?.();
          delete e.pendingKey;
        } else files.set(p, freshEntry({ path: p, kind: e.kind }));
      }
      const { sources, records, rows } = collect();
      status = {
        id, kind: 'ssh', label, state: 'error', files: files.size, records: rows,
        lastScanAt: status.lastScanAt, ms: now() - started, message: hide(explain(error)),
      };
      // Keep showing what was pulled before; retry on the next scan instead of waiting out the interval.
      const result = { records, sources, status, changed: false, titles: titleMap() };
      last = null;
      return result;
    }
  }

  async function readFiles(jobs) {
    const titleLines = [];
    const parser = createReadParser({
      onLines: (p, text) => files.get(p)?.parser?.push(text),
      onTitle: (line) => titleLines.push(`\u001eT\t${line}`),
      onDone: (p, bytes) => {
        const entry = files.get(p);
        if (!entry) return;
        if (bytes < 0) {
          // Shrank, rewritten, vanished or unreadable since the listing: read it whole on the next scan.
          if (entry.kind === 'opencode' || entry.kind === 'antigravity') {
            entry.parser?.discard?.();
            delete entry.pendingKey;
          } else files.set(p, { ...freshEntry({ path: p, kind: entry.kind }) });
          return;
        }
        if (entry.kind === 'opencode') {
          entry.offset = entry.parser?.cursor?.() ?? entry.offset;
        } else if (entry.kind === 'antigravity') {
          entry.parser?.finish?.();
        } else {
          entry.offset += bytes;
        }
        entry.key = entry.pendingKey ?? null;
        delete entry.pendingKey;
      },
    });
    const { stdout } = await exec(readScript(jobs), (chunk) => parser.push(chunk), readIdleTimeoutMs);
    if (stdout !== undefined) parser.push(stdout);
    if (!parser.end()) throw new Error('the connection closed before every file was read');
    if (titleLines.length) {
      for (const [key, title] of parseTitles(titleLines.join('\n'))) sessionTitles.set(key, title);
    }
  }

  // Details for one selected session, fetched only when the Session tab needs them. The SSH
  // request is skipped while the session's scanned file key is unchanged, and concurrent calls
  // for the same selection share one request.
  async function detail({ provider, id, paths, refresh = false } = {}) {
    if (closed) throw new Error('source closed');
    if (typeof provider !== 'string' || typeof id !== 'string' || !provider || !id) return null;
    const wanted = new Set(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : []);
    const entries = [];
    for (const [p, entry] of files) {
      if (entry.kind !== provider) continue;
      if (wanted.size ? wanted.has(p) : entryMatchesSession(entry, provider, id)) {
        entries.push({ path: p, kind: entry.kind, key: entry.key ?? null });
      }
    }
    const cacheKey = `${provider}\u0000${id}`;
    if (!entries.length) {
      detailCache.delete(cacheKey);
      return null;
    }
    const version = JSON.stringify(['ssh-detail-1', provider, id, entries.map((entry) => [entry.path, entry.kind, entry.key])]);
    const cached = detailCache.get(cacheKey);
    if (!refresh && cached?.version === version) return cached.promise;
    const promise = Promise.resolve().then(async () => {
      const script = detailScript(entries.map((entry) => ({ provider, id, path: entry.path })));
      const { stdout } = await exec(script, undefined, readIdleTimeoutMs);
      return parseDetailOutput(provider, stdout, { id, version });
    }).catch((error) => {
      if (detailCache.get(cacheKey)?.promise === promise) detailCache.delete(cacheKey);
      throw error;
    });
    detailCache.set(cacheKey, { version, promise });
    while (detailCache.size > 8) detailCache.delete(detailCache.keys().next().value);
    return promise;
  }

  // Runs one script over ssh. With onChunk, stdout is streamed to it and not kept.
  function exec(script, onChunk, idleMs = idleTimeoutMs) {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error('source closed'));
        return;
      }
      const [cmd, args] = command(host);
      let proc;
      try {
        proc = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        reject(error);
        return;
      }
      child = proc;
      let out = '';
      let err = '';
      let timer = null;
      // Once settled (timeout, parse error, close), later output is ignored: the caller has
      // already reset the files it was reading.
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child === proc) {
          child = null;
          abortExec = null;
        }
        fn(value);
      };
      abortExec = (error) => {
        proc.stdout.destroy();
        proc.stderr.destroy();
        settle(reject, error);
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          proc.kill();
          settle(reject, Object.assign(new Error(`no response from ${host} for ${Math.round(idleMs / 1000)} s`), { code: 'ETIMEDOUT' }));
        }, idleMs);
        timer.unref?.();
      };
      arm();
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        if (settled) return;
        arm();
        if (onChunk) {
          try {
            onChunk(chunk);
          } catch (error) {
            proc.kill();
            settle(reject, error);
          }
        } else out += chunk;
      });
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        if (err.length < 8192) err += chunk;
      });
      proc.on('error', (error) => settle(reject, error));
      proc.on('close', (code) => {
        if (closed) settle(reject, new Error('source closed'));
        else if (code === 0) settle(resolve, { stdout: onChunk ? undefined : out });
        else settle(reject, Object.assign(new Error(err.trim().split('\n').pop() || `ssh exited with code ${code}`), { exitCode: code }));
      });
      proc.stdin.on('error', () => {});
      proc.stdin.end(script);
    });
  }

  function freshEntry(file) {
    if (file.kind === 'opencode') {
      return { key: null, offset: 0, kind: 'opencode', ctx: {}, state: null, parser: createOpencodeSshParser({ host: id, names }) };
    }
    if (file.kind === 'antigravity') {
      const sessionId = path.posix.basename(file.path).replace(/\.db$/i, '').toLowerCase();
      const ctx = { sessionId };
      return { key: null, offset: 0, kind: 'antigravity', ctx, state: null, parser: createAntigravitySshParser({ host: id, names, sessionId }) };
    }
    const ctx = { sessionId: path.posix.basename(file.path).replace(/\.jsonl$/i, ''), project: path.posix.basename(path.posix.dirname(file.path)), host: id };
    return { key: null, offset: 0, kind: file.kind, ctx, state: null, parser: makeParser(file.kind, ctx) };
  }

  // Every row's host is this source's id; an older cache's state may name another, so restores are relabelled.
  function makeParser(kind, ctx, state) {
    const parser = kind === 'opencode'
      ? createOpencodeSshParser({ host: id, names, state })
      : kind === 'antigravity'
        ? createAntigravitySshParser({ host: id, names, sessionId: ctx?.sessionId ?? '', state })
        : kind === 'claude' ? createClaudeParser(ctx, state, { names }) : createCodexParser(ctx, state, { names });
    if (state) {
      const table = parser.table();
      table.host.fill(names.id(id), 0, table.length);
    }
    return parser;
  }

  function ensureParser(entry) {
    if (entry.parser) return true;
    try {
      entry.parser = makeParser(entry.kind, entry.ctx, entry.state);
      entry.state = null;
      return true;
    } catch {
      return false;
    }
  }

  function collect() {
    const sources = [];
    let rows = 0;
    for (const [p, entry] of files) {
      if (!ensureParser(entry)) continue;
      const table = entry.parser.table();
      sources.push({ id: p, table });
      rows += table.length;
    }
    return { sources, records: store.update(sources), rows };
  }

  // Titles are keyed the same way as the worker's session picker: by provider, source id and the
  // session id (Codex's UUID / OpenCode's ses_ id).
  function titleMap() {
    const out = new Map();
    for (const [key, title] of sessionTitles) {
      const split = key.indexOf('\u0000');
      if (split <= 0) continue;
      const provider = key.slice(0, split);
      const sessionId = key.slice(split + 1);
      out.set(sessionKey(provider, id, sessionId), title);
    }
    for (const [key, title] of fallbackTitles) {
      if (sessionTitles.has(key)) continue;
      const split = key.indexOf('\u0000');
      if (split <= 0) continue;
      const provider = key.slice(0, split);
      const sessionId = key.slice(split + 1);
      out.set(sessionKey(provider, id, sessionId), title);
    }
    return out;
  }

  // Resolves titles the regular scan could not see cheaply: Codex threads in state_*.sqlite
  // and Claude sessions-index/transcript previews. Only requested missing sessions are sent to
  // the host, and found titles are cached in the per-host cache file.
  async function resolveTitles({ sessions = [], refresh = false } = {}) {
    if (closed) throw new Error('source closed');
    const requests = [];
    const seen = new Set();
    for (const session of Array.isArray(sessions) ? sessions : []) {
      const provider = session?.provider;
      const sessionId = session?.id;
      if ((provider !== 'claude' && provider !== 'codex') || typeof sessionId !== 'string' || !sessionId) continue;
      const internal = `${provider}\u0000${sessionId}`;
      if (seen.has(internal)) continue;
      seen.add(internal);
      if (fallbackTitles.has(internal)) {
        requests.push({ provider, id: sessionId, internal });
        continue;
      }
      const primary = sessionTitles.get(internal);
      if (primary) {
        requests.push({ provider, id: sessionId, internal, title: primary });
        continue;
      }
      const paths = provider === 'claude' ? sessionEntryPaths('claude', sessionId) : [];
      const version = provider === 'claude'
        ? paths.map((p) => `${p}:${files.get(p)?.key ?? ''}`).sort().join('|')
        : 'codex';
      const miss = titleMisses.get(internal);
      if (!refresh && miss && miss.version === version && now() - miss.at < TITLE_RETRY_MS) continue;
      requests.push({ provider, id: sessionId, internal, path: paths[0] ?? '', paths, version, needsFetch: true });
    }
    const pending = requests.filter((request) => request.needsFetch);
    if (pending.length) {
      const jobs = [];
      for (const request of pending) {
        if (request.provider === 'claude') {
          if (request.paths.length) for (const path of request.paths) jobs.push({ provider: 'claude', id: request.id, path });
          else jobs.push({ provider: 'claude', id: request.id, path: '' });
        } else jobs.push({ provider: 'codex', id: request.id, path: '' });
      }
      const { stdout } = await exec(titleScript(jobs), undefined, readIdleTimeoutMs);
      const found = parseTitleOutput(stdout);
      let changed = false;
      for (const request of pending) {
        const title = found.get(request.internal);
        if (title) {
          fallbackTitles.set(request.internal, title);
          titleMisses.delete(request.internal);
          changed = true;
        } else {
          titleMisses.set(request.internal, { version: request.version, at: now() });
        }
      }
      if (changed) markDirty();
    }
    const out = new Map();
    for (const request of requests) {
      const title = fallbackTitles.get(request.internal) || sessionTitles.get(request.internal) || request.title;
      if (title) out.set(sessionKey(request.provider, id, request.id), title);
    }
    return out;
  }

  function sessionEntryPaths(provider, sessionId) {
    const out = [];
    for (const [p, entry] of files) {
      if (entry.kind === provider && entryMatchesSession(entry, provider, sessionId)) out.push(p);
    }
    return out;
  }

  function entryMatchesSession(entry, provider, sessionId) {
    const ctx = entry.ctx ?? {};
    if (provider === 'opencode') return true;
    if (provider === 'antigravity') return String(ctx.sessionId ?? '').toLowerCase() === sessionId.toLowerCase();
    if (provider === 'claude') {
      if (ctx.sessionId === sessionId || String(ctx.sessionId ?? '').toLowerCase() === sessionId.toLowerCase()) return true;
    } else if (provider === 'codex') {
      const candidate = String(ctx.sessionId ?? '').toLowerCase();
      if (candidate === sessionId.toLowerCase() || candidate.endsWith(`-${sessionId.toLowerCase()}`)) return true;
    }
    try {
      if (!entry.parser) ensureParser(entry);
      const table = entry.parser?.table?.();
      if (!table?.nameAt) return false;
      for (let i = 0; i < table.length; i++) {
        if (table.nameAt('provider', i) === provider && table.nameAt('sessionId', i) === sessionId) return true;
      }
    } catch {}
    return false;
  }

  async function loadCache() {
    if (!cacheFile) return;
    try {
      const raw = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      const legacy = LEGACY_CACHE_VERSIONS.has(raw?.version);
      if ((raw?.version !== CACHE_VERSION && !legacy) || raw.host !== host || typeof raw.files !== 'object' || raw.files === null) return;
      for (const [p, e] of Object.entries(raw.files)) {
        const validKind = e && (e.kind === 'claude' || e.kind === 'codex' || e.kind === 'opencode' || e.kind === 'antigravity');
        if (!validKind || !Number.isSafeInteger(e.offset) || e.offset < 0 || !e.state || typeof e.state !== 'object') continue;
        if (legacy && e.kind === 'codex') continue;
        files.set(p, { key: typeof e.key === 'string' ? e.key : null, offset: e.offset, kind: e.kind, ctx: { ...e.ctx, host: id }, state: e.state, parser: null });
      }
      if (raw.titles && typeof raw.titles === 'object' && !Array.isArray(raw.titles)) {
        for (const [key, title] of Object.entries(raw.titles)) {
          if (typeof key === 'string' && key && typeof title === 'string' && title.trim()) sessionTitles.set(key, title);
        }
      }
      if (raw.fallbackTitles && typeof raw.fallbackTitles === 'object' && !Array.isArray(raw.fallbackTitles)) {
        for (const [key, title] of Object.entries(raw.fallbackTitles)) {
          if (typeof key === 'string' && key && typeof title === 'string' && title.trim()) fallbackTitles.set(key, title);
        }
      }
      if (files.size) status = { ...status, records: 0 };
      if (legacy) markDirty();
    } catch {
      // No cache or unreadable: start fresh.
    }
  }

  function markDirty() {
    dirty = true;
    if (!cacheFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flush().catch(() => {});
    }, Math.max(0, lastSave + SAVE_EVERY_MS - now()));
    saveTimer.unref?.();
  }

  async function flush() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!dirty || !cacheFile) return;
    dirty = false;
    lastSave = now();
    const out = {};
    for (const [p, e] of files) {
      // Skip files with a read in progress: their parser may hold lines past the stored offset.
      if (e.key === null || 'pendingKey' in e) continue;
      out[p] = { key: e.key, offset: e.offset, kind: e.kind, ctx: e.ctx, state: e.parser ? e.parser.state() : e.state };
    }
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({
      version: CACHE_VERSION,
      host,
      files: out,
      titles: Object.fromEntries(sessionTitles),
      fallbackTitles: Object.fromEntries(fallbackTitles),
    }));
    await fs.rename(tmp, cacheFile);
  }

  return {
    id,
    kind: 'ssh',
    label,
    scan,
    detail,
    resolveTitles,
    status: () => status,
    flush,
    // Stops any running ssh, waits for its scan to unwind, then saves once. A closed source never
    // writes its cache again.
    async close() {
      if (closed) return;
      closed = true;
      child?.kill();
      abortExec?.(new Error('source closed'));
      await inFlight?.catch(() => {});
      dirty = true;
      await flush().catch(() => {});
      clearTimeout(saveTimer);
      saveTimer = null;
      detailCache.clear();
      titleMisses.clear();
    },
  };
}

// Turns ssh failures into one line a person can act on.
export function explain(error) {
  const msg = String(error?.message ?? error);
  if (error?.code === 'ENOENT') return 'ssh was not found on this machine. Install OpenSSH or add it to PATH.';
  if (/Permission denied/i.test(msg)) return 'SSH login was refused. Use a key or ssh-agent; passwords are not supported.';
  if (/Could not resolve hostname|Name or service not known/i.test(msg)) return 'Unknown host. Check the name, or add it to ~/.ssh/config.';
  if (/Host key verification failed/i.test(msg)) return 'Host key not trusted yet. Connect once with ssh in a terminal to accept it.';
  if (/Connection (timed out|refused)|ETIMEDOUT|No route to host/i.test(msg)) return `Could not connect: ${msg}`;
  return msg;
}

// Keys are `size:mtime`, as the local scanner's canTail: only a file that grew, with an mtime no older,
// may be an append. The remote read also checks the byte before the offset is LF.
function grew(prevKey, key) {
  if (typeof prevKey !== 'string') return false;
  const [prevSize, prevMtime] = prevKey.split(':').map(Number);
  const [size, mtime] = String(key).split(':').map(Number);
  return [prevSize, prevMtime, size, mtime].every(Number.isFinite) && size > prevSize && mtime >= prevMtime;
}
