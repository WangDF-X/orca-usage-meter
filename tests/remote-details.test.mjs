import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DEFAULT_CATALOG } from '../src/core/pricing.mjs';
import { sessionKey } from '../src/core/sessions.mjs';
import { asTable } from '../src/core/table.mjs';
import { buildTranscriptContext, readTranscriptContext } from '../src/node/session-context.mjs';
import { readAntigravityContext } from '../src/node/antigravity-source.mjs';
import { createSessionDetails } from '../src/node/session-details.mjs';
import { detailScript, parseDetailOutput, parseTitleOutput, titleScript } from '../src/node/ssh-detail.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const shell = spawnSync('sh', ['-c', 'command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1'], { encoding: 'utf8' });
const hasShell = !shell.error && shell.status === 0;

function posixPath(file) {
  return path.resolve(file).split(path.sep).join('/');
}

function runDetail(provider, id, file) {
  const script = detailScript([{ provider, id, path: posixPath(file) }]);
  const result = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', maxBuffer: 32 << 20 });
  assert.equal(result.status, 0, result.stderr);
  return parseDetailOutput(provider, result.stdout, { id, version: 'test' });
}

test('incomplete remote detail output is rejected instead of looking like empty data', () => {
  assert.throws(() => parseDetailOutput('codex', '\x1eF\t/a.jsonl\n', { id: 's1' }), /closed before sending/);
});

test('compact Claude rows match the local transcript context builder', { skip: !hasShell }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-claude-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's1.jsonl');
  const started = Date.UTC(2026, 10, 21, 13);
  const stamp = (ms) => new Date(ms).toISOString();
  const rows = [
    { type: 'user', uuid: 'u1', sessionId: 's1', timestamp: stamp(started), message: { content: 'hello world' } },
    { type: 'assistant', sessionId: 's1', timestamp: stamp(started + 1_000), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 10 } } },
    { type: 'user', uuid: 'u2', sessionId: 's1', timestamp: stamp(started + 1_500), message: { content: [{ type: 'tool_result', content: 'x'.repeat(400) }] } },
    { type: 'attachment', sessionId: 's1', timestamp: stamp(started + 1_600), attachment: { type: 'file', content: 'a'.repeat(120) } },
    { type: 'user', uuid: 'u3', sessionId: 's1', timestamp: stamp(started + 1_700), isMeta: true, message: { content: 'meta' } },
    { type: 'assistant', sessionId: 's1', timestamp: stamp(started + 2_000), requestId: 'r2', message: { id: 'm2', model: 'claude-sonnet-4-5', usage: { input_tokens: 300, output_tokens: 30, cache_read_input_tokens: 200, cache_creation_input_tokens: 0 } } },
    { type: 'system', sessionId: 's1', timestamp: stamp(started + 2_500), subtype: 'compact_boundary' },
    { type: 'user', uuid: 'u4', sessionId: 's1', timestamp: stamp(started + 3_000), message: { content: 'after compact' } },
    { type: 'assistant', sessionId: 's1', timestamp: stamp(started + 4_000), requestId: 'r3', message: { id: 'm3', model: 'claude-sonnet-4-5', usage: { input_tokens: 40, output_tokens: 10, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 } } },
  ];
  await fs.writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const local = await readTranscriptContext(file, 'claude', 's1', { catalog: DEFAULT_CATALOG });
  const detail = runDetail('claude', 's1', file);
  const remote = await createSessionDetails().context({ id: 's1', provider: 'claude', host: 'ssh:box' }, [], new Map(), DEFAULT_CATALOG, detail);
  assert.deepEqual(remote, local);
  assert.equal(await createSessionDetails().performance({ id: 's1', provider: 'claude', host: 'ssh:box' }, [], new Map(), detail), null);
});

test('compact Codex rows match local context and performance', { skip: !hasShell }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-codex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'rollout-s1.jsonl');
  const started = Date.UTC(2026, 10, 21, 13);
  const stamp = (ms) => new Date(ms).toISOString();
  const rows = [
    { type: 'session_meta', timestamp: stamp(started), payload: { id: 's1', cwd: '/srv/app', base_instructions: { text: 'p'.repeat(4_000), provenance: { type: 'model', model: 'gpt-6-sol' } } } },
    { type: 'turn_context', timestamp: stamp(started), payload: { model: 'gpt-6-sol', turn_id: 't1' } },
    { type: 'event_msg', timestamp: stamp(started), payload: { type: 'task_started', turn_id: 't1', model_context_window: 400_000 } },
    { type: 'response_item', timestamp: stamp(started + 100), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } },
    { type: 'event_msg', timestamp: stamp(started + 1_000), payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 5_000, cached_input_tokens: 1_000, output_tokens: 100 }, total_token_usage: { input_tokens: 5_000, output_tokens: 100 } } } },
    { type: 'response_item', timestamp: stamp(started + 1_100), payload: { type: 'function_call', call_id: 'c1', name: 'shell' } },
    { type: 'response_item', timestamp: stamp(started + 1_200), payload: { type: 'function_call_output', call_id: 'c1', output: 'z'.repeat(2_000) } },
    { type: 'event_msg', timestamp: stamp(started + 4_000), payload: { type: 'task_complete', turn_id: 't1', duration_ms: 5_000, time_to_first_token_ms: 800 } },
    { type: 'turn_context', timestamp: stamp(started + 5_000), payload: { model: 'gpt-6-sol', turn_id: 't2' } },
    { type: 'event_msg', timestamp: stamp(started + 5_000), payload: { type: 'task_started', turn_id: 't2', model_context_window: 400_000 } },
    { type: 'response_item', timestamp: stamp(started + 5_100), payload: { type: 'response_item_placeholder' } },
    { type: 'response_item', timestamp: stamp(started + 5_100), payload: { type: 'additional_tools', tools: [{ name: 'x', description: 'y'.repeat(300) }] } },
    { type: 'event_msg', timestamp: stamp(started + 6_000), payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 9_000, cached_input_tokens: 2_000, output_tokens: 200 }, total_token_usage: { input_tokens: 9_000, output_tokens: 200 } } } },
    { type: 'compacted', timestamp: stamp(started + 7_000) },
    { type: 'response_item', timestamp: stamp(started + 8_100), payload: { type: 'function_call_output', output: 'k'.repeat(500) } },
    { type: 'event_msg', timestamp: stamp(started + 8_000), payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1_000, cached_input_tokens: 100, output_tokens: 50 }, total_token_usage: { input_tokens: 10_000, output_tokens: 250 } } } },
    { type: 'event_msg', timestamp: stamp(started + 8_500), payload: { type: 'task_complete', turn_id: 't2', duration_ms: 3_000, time_to_first_token_ms: 500 } },
  ];
  await fs.writeFile(file, rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  const catalog = DEFAULT_CATALOG;
  const local = await readTranscriptContext(file, 'codex', 's1', { catalog });
  const detail = runDetail('codex', 's1', file);
  const remote = await createSessionDetails().context({ id: 's1', provider: 'codex', host: 'ssh:box' }, [], new Map(), catalog, detail);
  assert.deepEqual(remote, local);
  assert.deepEqual(remote.latest.limit, 400_000);

  const table = asTable([
    { provider: 'codex', model: 'gpt-6-sol', sessionId: 's1', host: 'local', ts: stamp(started), key: JSON.stringify(['codex', 't', 't1', 'm', 'ts', 'total', 'usage']), input: 0, output: 100, cacheRead: 0, cacheWrite: 0 },
    { provider: 'codex', model: 'gpt-6-sol', sessionId: 's1', host: 'local', ts: stamp(started + 5_000), key: JSON.stringify(['codex', 't', 't2', 'm', 'ts', 'total', 'usage']), input: 0, output: 200, cacheRead: 0, cacheWrite: 0 },
  ]);
  const parts = [{ table, rows: [0, 1] }];
  const localPerf = await createSessionDetails().performance({ id: 's1', provider: 'codex', host: 'local' }, parts, new Map([[table, { id: file, table }]]));
  const remotePerf = await createSessionDetails().performance({ id: 's1', provider: 'codex', host: 'ssh:box' }, parts, new Map(), detail);
  assert.deepEqual(remotePerf, localPerf);
  assert.equal(remotePerf.sampleCount, 2);
  assert.equal(remotePerf.speed.samples, 2);
});

function runTitleScript(jobs, env = {}) {
  const result = spawnSync('sh', ['-s'], {
    input: titleScript(jobs), encoding: 'utf8', maxBuffer: 4 << 20, env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return parseTitleOutput(result.stdout);
}

test('remote Claude titles prefer sessions-index, then custom-title/summary/first prompt preview', { skip: !hasShell }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-title-claude-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's1.jsonl');
  const started = new Date().toISOString();
  await fs.writeFile(file, [
    JSON.stringify({ type: 'user', sessionId: 's1', timestamp: started, message: { content: 'This is a long first user prompt that should be shortened' } }),
    JSON.stringify({ type: 'assistant', sessionId: 's1', timestamp: started, message: { id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 1, output_tokens: 1 } } }),
  ].join('\n') + '\n');
  const table = asTable([{ provider: 'claude', sessionId: 's1' }]);
  const local = await createSessionDetails().titles([{ id: file, table }], []);
  const remote = runTitleScript([{ provider: 'claude', id: 's1', path: posixPath(file) }]);
  assert.equal(remote.get('claude\x00s1'), local.get(sessionKey('claude', 'local', 's1')));
  assert.equal(remote.get('claude\x00s1'), 'This is a long firs…');

  await fs.writeFile(file, [
    JSON.stringify({ type: 'user', sessionId: 's1', timestamp: started, message: { content: 'first prompt' } }),
    JSON.stringify({ type: 'summary', sessionId: 's1', summary: 'Old summary' }),
    JSON.stringify({ type: 'custom-title', sessionId: 's1', customTitle: 'Renamed title' }),
  ].join('\n') + '\n');
  assert.equal(runTitleScript([{ provider: 'claude', id: 's1', path: posixPath(file) }]).get('claude\x00s1'), 'Renamed title');

  await fs.writeFile(path.join(dir, 'sessions-index.json'), JSON.stringify({
    entries: [{ sessionId: 's1', customTitle: 'Indexed title' }],
  }));
  assert.equal(runTitleScript([{ provider: 'claude', id: 's1', path: posixPath(file) }]).get('claude\x00s1'), 'Indexed title');
});

test('remote Codex title fallback reads the newest state sqlite threads table', { skip: !hasShell || !sqlite }, async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-title-codex-'));
  const codexDir = path.join(home, '.codex');
  await fs.mkdir(codexDir, { recursive: true });
  const db = new sqlite.DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
  t.after(async () => {
    db.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE threads (id TEXT, name TEXT, title TEXT)');
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?)');
  insert.run('codex-title', null, 'First message title');
  insert.run('codex-name', 'Manual thread name', 'Ignored title');
  insert.run('codex-blank-name', '   ', 'Fallback after blank name');
  const titles = runTitleScript([
    { provider: 'codex', id: 'codex-title' },
    { provider: 'codex', id: 'codex-name' },
    { provider: 'codex', id: 'codex-blank-name' },
    { provider: 'codex', id: 'codex-missing' },
  ], { CODEX_HOME: posixPath(codexDir), HOME: posixPath(home) });
  assert.equal(titles.get('codex\x00codex-title'), 'First message title');
  assert.equal(titles.get('codex\x00codex-name'), 'Manual thread name');
  assert.equal(titles.get('codex\x00codex-blank-name'), 'Fallback after blank name');
  assert.equal(titles.has('codex\x00codex-missing'), false);
});

test('remote OpenCode detail SQL matches local context and performance', { skip: !hasShell || !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-opencode-'));
  const file = path.join(dir, 'opencode.db');
  const started = Date.UTC(2026, 10, 21, 13);
  const db = new sqlite.DatabaseSync(file);
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE session_v2 (id TEXT, title TEXT, time_created INTEGER, fork_session_id TEXT);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT, seq INTEGER);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, type TEXT, data TEXT);
    CREATE TABLE instruction_state (session_id TEXT, epoch_start INTEGER, initial_values TEXT, current_values TEXT);
    CREATE TABLE instruction_blob (hash TEXT, value TEXT);
  `);
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_remote', 'Remote OpenCode', started, null);
  const add = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
  const part = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)');
  const blob = db.prepare('INSERT INTO instruction_blob VALUES (?, ?)');
  blob.run('original-files', JSON.stringify([{ path: 'AGENTS.md', content: 'i'.repeat(40) }]));
  blob.run('tools', JSON.stringify({ namespaces: [{ entries: [{ line: 't'.repeat(80) }] }] }));
  db.prepare('INSERT INTO instruction_state VALUES (?, ?, ?, ?)').run('ses_remote', 0,
    JSON.stringify({ 'core/instructions': 'original-files', 'core/codemode': 'tools' }), JSON.stringify({}));
  const data = (time, input, content) => JSON.stringify({ time, content, tokens: { input, output: 80, reasoning: 20, cache: { read: 60, write: 10 } }, model: { id: 'glm-5', providerID: 'opencode' } });
  const tool = (length) => JSON.stringify({ state: { status: 'completed', content: [{ type: 'text', text: 't'.repeat(length) }] } });
  const system = JSON.stringify({ text: 's'.repeat(40), metadata: { notice: 'instructions' } });
  add.run('system', 'ses_remote', 'system', started, system, 1);
  add.run('prompt', 'ses_remote', 'user', started, JSON.stringify({ text: 'u'.repeat(24) }), 2);
  add.run('current', 'ses_remote', 'assistant', started, data({ firstToken: started + 500, streamed: started + 2_500, completed: started + 3_000 }, 80, [{ type: 'text', text: 'r'.repeat(16) }]), 3);
  part.run('current', 'ses_remote', 'tool', tool(80));
  add.run('older-untimed', 'ses_remote', 'assistant', started + 4_000, data({ streamed: started + 4_900, completed: started + 5_000 }, 40), 4);
  part.run('older-untimed', 'ses_remote', 'tool', tool(800));
  add.run('compact', 'ses_remote', 'compaction', started + 6_000, '{"status":"completed","summary":"not sent yet"}', 5);

  const table = asTable([]);
  const parts = [{ table, rows: [] }];
  const localFiles = new Map([[table, { id: file, table }]]);
  const localDetails = createSessionDetails();
  const localContext = await localDetails.context({ id: 'ses_remote', provider: 'opencode', host: 'local' }, parts, localFiles, DEFAULT_CATALOG);
  const localPerf = await localDetails.performance({ id: 'ses_remote', provider: 'opencode', host: 'local' }, parts, localFiles);
  const detail = runDetail('opencode', 'ses_remote', file);
  const remoteDetails = createSessionDetails();
  const remoteContext = await remoteDetails.context({ id: 'ses_remote', provider: 'opencode', host: 'ssh:box' }, [], new Map(), DEFAULT_CATALOG, detail);
  const remotePerf = await remoteDetails.performance({ id: 'ses_remote', provider: 'opencode', host: 'ssh:box' }, [], new Map(), detail);
  assert.deepEqual(remoteContext, localContext);
  assert.deepEqual(remotePerf, localPerf);
  assert.equal(remotePerf.sampleCount, 2);
});

test('remote OpenCode legacy v1 detail matches local context and performance', { skip: !hasShell || !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-opencode-v1-'));
  const file = path.join(dir, 'opencode.db');
  const started = Date.UTC(2026, 10, 21, 13);
  const db = new sqlite.DatabaseSync(file);
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE session (id TEXT, directory TEXT);
    CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (message_id TEXT, session_id TEXT, data TEXT);
  `);
  db.prepare('INSERT INTO session VALUES (?, ?)').run('ses_v1', '/home/me/app');
  const add = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
  const part = db.prepare('INSERT INTO part VALUES (?, ?, ?)');
  add.run('u1', 'ses_v1', started, JSON.stringify({ role: 'user', time: { created: started } }));
  add.run('a1', 'ses_v1', started, JSON.stringify({
    role: 'assistant',
    time: { firstToken: started + 500, streamed: started + 2_500, completed: started + 3_000 },
    tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 40, write: 10 } },
    modelID: 'glm-5', providerID: 'opencode',
  }));
  part.run('a1', 'ses_v1', JSON.stringify({ type: 'text', text: 'r'.repeat(80) }));
  const table = asTable([]);
  const parts = [{ table, rows: [] }];
  const localFiles = new Map([[table, { id: file, table }]]);
  const localDetails = createSessionDetails();
  const localContext = await localDetails.context({ id: 'ses_v1', provider: 'opencode', host: 'local' }, parts, localFiles, DEFAULT_CATALOG);
  const localPerf = await localDetails.performance({ id: 'ses_v1', provider: 'opencode', host: 'local' }, parts, localFiles);
  const detail = runDetail('opencode', 'ses_v1', file);
  const remoteDetails = createSessionDetails();
  const remoteContext = await remoteDetails.context({ id: 'ses_v1', provider: 'opencode', host: 'ssh:box' }, [], new Map(), DEFAULT_CATALOG, detail);
  const remotePerf = await remoteDetails.performance({ id: 'ses_v1', provider: 'opencode', host: 'ssh:box' }, [], new Map(), detail);
  assert.deepEqual(remoteContext, localContext);
  assert.deepEqual(remotePerf, localPerf);
});

test('remote Antigravity detail matches local context and expected performance', { skip: !hasShell || !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-remote-agy-'));
  const id = 'e9d4881f-16c2-45cf-a930-d7b709acd99d';
  const file = path.join(dir, `${id}.db`);
  const first = Date.UTC(2026, 10, 21, 13);
  const varint = (value) => {
    let n = value;
    const bytes = [];
    while (n >= 128) {
      bytes.push((n % 128) + 128);
      n = Math.floor(n / 128);
    }
    return Buffer.from([...bytes, n]);
  };
  const wire = (...fields) => Buffer.concat(fields.flatMap(([field, value]) => {
    if (typeof value === 'number') return [varint(field * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(field * 8 + 2), varint(bytes.length), bytes];
  }));
  const stamp = (ms) => wire([1, Math.floor(ms / 1000)]);
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response-1']);
  const generation = wire([1, wire(
    [4, usage],
    [19, 'gemini-4-hydrogen'],
    [9, wire([4, stamp(first)])],
    [11, wire([1, 5])],
    [12, wire([1, 1])],
  )]);
  const db = new sqlite.DatabaseSync(file);
  t.after(async () => {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY, data BLOB);
    CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
  `);
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', wire([1, wire([1, 'file:///home/me/example-project'])], [2, stamp(first)]));
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, generation);
  const step = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)');
  step.run(0, 14, 3, null, null);
  step.run(1, 15, 3, wire([1, stamp(first)], [9, usage]), null);
  const localContext = readAntigravityContext(db, { catalog: DEFAULT_CATALOG });
  const detail = runDetail('antigravity', id, file);
  const details = createSessionDetails();
  const remoteContext = await details.context({ id, provider: 'antigravity', host: 'ssh:box' }, [], new Map(), DEFAULT_CATALOG, detail);
  const remotePerf = await details.performance({ id, provider: 'antigravity', host: 'ssh:box' }, [], new Map(), detail);
  assert.deepEqual(remoteContext, localContext);
  assert.deepEqual(remotePerf, {
    kind: 'generation',
    sampleCount: 1,
    first: { value: 1_000, samples: 1 },
    duration: { value: 5_000, samples: 1 },
    speed: { value: 5, samples: 1 },
  });
});

test('compact context builder accepts rows from the remote projection without local files', () => {
  const rows = [
    { type: 'user', isCompactSummary: false, isMeta: false, isPrompt: true, arrivals: [['messages', 10]], uuid: 'u1' },
    { type: 'assistant', timestamp: new Date(Date.UTC(2026, 10, 21, 13)).toISOString(), requestId: 'r1', message: { id: 'm1', model: 'claude-sonnet-4-5', usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 0 } } },
  ];
  const context = buildTranscriptContext('claude', 's1', rows);
  assert.equal(context.latest.tokens, 120);
  assert.equal(context.latest.limit, 200_000);
});
