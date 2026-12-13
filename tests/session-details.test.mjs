import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSessionDetails } from '../src/node/session-details.mjs';
import { readOpenCodeContext } from '../src/node/session-context.mjs';
import { apportion } from '../src/core/session-context.mjs';
import { createSessionIndex, searchSessionChoices, sessionKey } from '../src/core/sessions.mjs';
import { asTable } from '../src/core/table.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const started = Date.UTC(2026, 10, 21, 13);

test('context categories add up to the recorded total after rounding', () => {
  assert.deepEqual(apportion(10, [1, 1, 1]), [4, 3, 3]);
  assert.deepEqual(apportion(7, [0, 0]), [4, 3]);
  assert.deepEqual(apportion(0, [1, 2]), [0, 0]);
  for (let n = 1; n < 50; n++) assert.equal(apportion(n, [3, 0.5, 7, 11]).reduce((a, b) => a + b, 0), n);
});

test('Codex indexes its historical titles and only uses completed turns for end-to-end TPS', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-codex-details-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = 'bf6fd7f1-83e8-4808-a530-98e525bce86a';
  const sessionId = `rollout-2026-11-21T13-00-00-${id}`;
  const record = { provider: 'codex', model: 'gpt-6-sol', sessionId, host: 'local', ts: started, input: 20, output: 80 };
  const turnKey = (turn) => JSON.stringify(['codex', 't', turn, 'm', 'ts']);
  const completed = (turn_id, duration_ms, time_to_first_token_ms) => JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id, duration_ms, time_to_first_token_ms } });
  const transcript = path.join(dir, `${sessionId}.jsonl`);
  await fs.writeFile(transcript, `${completed('done', 4_000, 600)}\n${completed('no-usage', 2_000, null)}\n`);
  await fs.writeFile(path.join(dir, 'session_index.jsonl'), `${JSON.stringify({ id, thread_name: 'Previous title' })}\n${JSON.stringify({ id, thread_name: 'Fix test reports' })}\n`);
  const table = asTable([
    { ...record, key: turnKey('done') }, { ...record, key: turnKey('done') }, { ...record, key: turnKey('working'), output: 900 },
  ]);
  const file = { id: transcript, table };
  const details = createSessionDetails();
  const titles = await details.titles([file], [{ kind: 'codex', state: 'ok', path: dir }]);
  const index = createSessionIndex();
  index.update([table]);
  const key = sessionKey('codex', 'local', id);
  const choices = searchSessionChoices(index.recent().map((meta) => ({ ...meta, title: titles.get(meta.key) })), new Map(), 'fix reports').choices;
  assert.equal(choices[0]?.title, 'Fix test reports');
  assert.equal(choices[0]?.open, false);
  const metrics = await details.performance(choices[0], index.parts(key), new Map([[table, file]]));
  assert.deepEqual(metrics, {
    kind: 'turn',
    sampleCount: 2,
    first: { value: 600, samples: 1 },
    speed: { value: 20, samples: 1 },
    duration: { value: 3_000, samples: 2 },
  });
});

test('Codex context uses per-request input, ignores repeated counts, and marks explicit compaction', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-codex-context-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'codex.jsonl');
  const row = (i, type, payload) => ({ timestamp: new Date(started + i * 1000).toISOString(), type, payload });
  const start = (i, turn_id) => row(i, 'event_msg', { type: 'task_started', turn_id, model_context_window: i === 0 ? 100_000 : undefined });
  const count = (i, input_tokens, total_tokens) => row(i, 'event_msg', {
    type: 'token_count', info: {
      last_token_usage: { input_tokens, cached_input_tokens: 5_000, output_tokens: 100 },
      total_token_usage: { total_tokens },
    },
  });
  const events = [
    row(-2, 'session_meta', { base_instructions: { text: 'a'.repeat(2_000), provenance: { type: 'model', model: 'gpt-5.4' } } }),
    row(-1, 'turn_context', { model: 'gpt-5.4' }),
    start(0, 'a'), count(1, 20_000, 20_100), count(2, 99_000, 20_100),
    row(3, 'response_item', { type: 'function_call_output', output: 'fixture output' }),
    count(4, 40_000, 60_200), row(5, 'compacted', {}),
    count(6, 12_000, 72_300), start(7, 'b'), count(8, 10_000, 82_400),
  ];
  await fs.writeFile(transcript, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
  const details = createSessionDetails();
  const table = asTable([]);
  const session = { id: 's1', provider: 'codex', host: 'local' };
  const parts = [{ table }];
  const files = new Map([[table, { id: transcript, table }]]);
  const context = await details.context(session, parts, files);
  assert.deepEqual(context.latest, { at: started + 8_000, tokens: 10_000, limit: null, estimated: false });
  assert.deepEqual(context.turns, [
    { number: 1, first: 20_000, peak: 40_000, compactions: 1 },
    { number: 2, first: 10_000, peak: 10_000, compactions: 0 },
  ]);
  assert.equal(context.compactions, 1);
  assert.equal(context.composition.startup, 500, 'the recorded base prompt survives compaction and counts only once');
  assert.equal(Object.values(context.composition).reduce((a, b) => a + b, 0), 10_000);
  await fs.appendFile(transcript, `${JSON.stringify(count(9, 13_000, 95_500))}\n`);
  assert.equal((await details.context(session, parts, files)).latest.tokens, 13_000);
  const switched = [row(10, 'turn_context', { turn_id: 'c', model: 'gpt-5.5' }), count(11, 15_000, 110_600)];
  await fs.appendFile(transcript, switched.map((event) => `${JSON.stringify(event)}\n`).join(''));
  const changed = await details.context(session, parts, files);
  assert.equal(changed.latest.tokens, 15_000);
  assert.equal(changed.composition.startup, undefined, 'the old model prompt is not attributed to the new model');
});

test('Claude context includes fresh cache content and treats tool results and summaries as part of the same turn', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-claude-context-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'claude.jsonl');
  const request = (id, overrides = {}) => ({
    type: 'assistant', message: { id, model: 'claude-sonnet-4-5', usage: {
      input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 50, cache_creation_input_tokens: 100, ...overrides,
    } },
  });
  const rows = [
    { type: 'user', uuid: 'u', message: { content: 'Please check the fixture' } },
    request('one'),
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'fixture output' }] } },
    request('two', { cache_read_input_tokens: 50, cache_creation_input_tokens: 250 }),
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'user', isCompactSummary: true, message: { content: 'Short summary of the fixture' } },
    request('three', { cache_creation_input_tokens: 10 }),
    { ...request('sidechain', { input_tokens: 20_000 }), isSidechain: true },
  ];
  await fs.writeFile(transcript, rows.map((row, i) => `${JSON.stringify({ ...row, sessionId: 's1', timestamp: new Date(started + i * 1000).toISOString() })}\n`).join(''));
  const table = asTable([]);
  const context = await createSessionDetails().context({ id: 's1', host: 'local', provider: 'claude' }, [{ table }], new Map([[table, { id: transcript }]]));
  assert.equal(context.latest.tokens, 65);
  assert.deepEqual(context.turns, [{ number: 1, first: 155, peak: 305, compactions: 1 }]);
  assert.ok(context.composition.compaction > 0);
  assert.equal(Object.values(context.composition).reduce((a, b) => a + b, 0), 65);
});

test('OpenCode reads titles and distinguishes first output, stream end and completion', { skip: !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-opencode-details-'));
  const file = path.join(dir, 'custom.sqlite');
  const db = new sqlite.DatabaseSync(file);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT, title TEXT, time_created INTEGER, fork_session_id TEXT);
      CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT, seq INTEGER);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, type TEXT, data TEXT);
      CREATE TABLE instruction_state (session_id TEXT, epoch_start INTEGER, initial_values TEXT, current_values TEXT);
      CREATE TABLE instruction_blob (hash TEXT, value TEXT);
    `);
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_1', 'Build sidebar', started, 'parent');
    const add = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
    const part = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)');
    const blob = db.prepare('INSERT INTO instruction_blob VALUES (?, ?)');
    blob.run('original-files', JSON.stringify([{ path: 'AGENTS.md', content: 'i'.repeat(40) }]));
    blob.run('cwd-files', JSON.stringify({ path: 'CLAUDE.md', content: 'p'.repeat(20) }));
    blob.run('tools', JSON.stringify({ namespaces: [{ entries: [{ line: 't'.repeat(80) }] }] }));
    blob.run('agent', JSON.stringify({ active: 'a'.repeat(20), inactive: 'i'.repeat(400), changed: 'c'.repeat(400) }));
    blob.run('environment', JSON.stringify('e'.repeat(40)));
    blob.run('future-files', JSON.stringify([{ path: 'AGENTS.md', content: 'f'.repeat(400) }]));
    db.prepare('INSERT INTO instruction_state VALUES (?, ?, ?, ?)').run('ses_1', 2,
      JSON.stringify({
        'core/instructions': 'original-files', 'core/cwd-instructions': 'cwd-files', 'core/codemode': 'tools',
        'core/agent': 'agent', 'core/environment': 'environment',
      }),
      JSON.stringify({ 'core/instructions': 'future-files' }));
    const data = (time, input, content) => JSON.stringify({ time, content, tokens: { input, output: 80, reasoning: 20, cache: { read: 60, write: 10 } } });
    const tool = (length) => JSON.stringify({ state: { status: 'completed', content: [{ type: 'text', text: 't'.repeat(length) }] } });
    add.run('copied', 'ses_1', 'assistant', started - 100, data({ firstToken: started + 50, streamed: started + 100, completed: started + 200 }, 10_000, [{ type: 'text', text: 'c'.repeat(8) }]), 0);
    add.run('superseded', 'ses_1', 'system', started, JSON.stringify({ text: 's'.repeat(40), metadata: { notice: 'instructions' } }), 1);
    add.run('update', 'ses_1', 'system', started, JSON.stringify({ text: 's'.repeat(12), metadata: { notice: 'instructions' } }), 3);
    add.run('system', 'ses_1', 'system', started, JSON.stringify({ text: 's'.repeat(40) }), 4);
    add.run('prompt', 'ses_1', 'user', started, JSON.stringify({ text: 'u'.repeat(24) }), 5);
    add.run('current', 'ses_1', 'assistant', started, data({ firstToken: started + 500, streamed: started + 2_500, completed: started + 3_000 }, 80, [{ type: 'text', text: 'r'.repeat(16) }]), 6);
    part.run('current', 'ses_1', 'tool', tool(80));
    add.run('older-untimed', 'ses_1', 'assistant', started + 4_000, data({ streamed: started + 4_900, completed: started + 5_000 }, 40), 7);
    part.run('older-untimed', 'ses_1', 'tool', tool(800));
    add.run('compact', 'ses_1', 'compaction', started + 6_000, '{"status":"completed","summary":"not sent yet"}', 8);
  } finally {
    db.close();
  }
  const table = asTable([{ provider: 'opencode', sessionId: 'ses_1', ts: started, output: 80 }]);
  const source = { id: file, table };
  const details = createSessionDetails();
  assert.equal((await details.titles([source], [])).get(sessionKey('opencode', 'local', 'ses_1')), 'Build sidebar');
  const session = { id: 'ses_1', provider: 'opencode', host: 'local' };
  const parts = [{ table, rows: [0] }];
  const files = new Map([[table, source]]);
  const metrics = await details.performance(session, parts, files);
  assert.deepEqual(metrics, {
    kind: 'generation',
    sampleCount: 2,
    first: { value: 500, samples: 1 },
    speed: { value: 50, samples: 1 },
    duration: { value: 2_000, samples: 2 },
  });
  const context = await details.context(session, parts, files);
  assert.equal(context.latest.tokens, 110);
  assert.deepEqual(context.turns, [{ number: 1, first: 150, peak: 150, compactions: 1 }]);
  assert.deepEqual(context.composition, { messages: 6, replies: 6, injected: 28, tools: 20, instructionFiles: 15, toolCatalog: 20, unattributed: 15 });

  const next = new sqlite.DatabaseSync(file);
  try {
    next.exec("UPDATE instruction_state SET epoch_start = 8, initial_values = current_values WHERE session_id = 'ses_1'");
    assert.deepEqual(readOpenCodeContext(next, 'ses_1').composition, { messages: 6, replies: 6, injected: 23, tools: 20, unattributed: 55 },
      'an epoch opened after the measured request cannot explain its input');
  } finally {
    next.close();
  }
});

test('legacy OpenCode keeps a compaction and its automatic follow-up in the human turn', { skip: !sqlite }, (t) => {
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (message_id TEXT, session_id TEXT, data TEXT);');
  const add = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
  const part = db.prepare('INSERT INTO part VALUES (?, ?, ?)');
  const rows = [
    ['prompt', { role: 'user' }],
    ['call', { role: 'assistant', tokens: { input: 345 } }],
    ['trigger', { role: 'user' }],
    ['summary', { role: 'assistant', summary: true, time: { completed: started + 4 }, tokens: { input: 789 } }],
    ['follow-up', { role: 'user' }],
    ['after', { role: 'assistant', tokens: { input: 123 } }],
  ];
  rows.forEach(([id, data], i) => add.run(id, 's1', started + i, JSON.stringify(data)));
  part.run('prompt', 's1', JSON.stringify({ type: 'text', text: 'u'.repeat(120) }));
  part.run('call', 's1', JSON.stringify({ type: 'tool', state: { status: 'completed', output: 't'.repeat(280) } }));
  part.run('trigger', 's1', '{"type":"compaction"}');
  part.run('summary', 's1', JSON.stringify({ type: 'text', text: 's'.repeat(48) }));
  part.run('follow-up', 's1', JSON.stringify({ type: 'text', text: 'n'.repeat(16), synthetic: true, metadata: { compaction_continue: true } }));
  const context = readOpenCodeContext(db, 's1');
  assert.equal(context.latest.tokens, 123);
  assert.deepEqual(context.turns, [{ number: 1, first: 345, peak: 345, compactions: 1 }]);
  assert.deepEqual(context.composition, { compaction: 12, injected: 4, unattributed: 107 });
});

test('Codex context defers tool outputs logged before their call request token_count and counts additional_tools', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-codex-defer-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'codex-defer.jsonl');
  const row = (i, type, payload) => ({ timestamp: new Date(started + i * 1000).toISOString(), type, payload });
  const count = (i, input_tokens, total_tokens) => row(i, 'event_msg', {
    type: 'token_count', info: {
      last_token_usage: { input_tokens, cached_input_tokens: 0, output_tokens: 100 },
      total_token_usage: { total_tokens },
    },
  });
  const events = [
    row(0, 'session_meta', { base_instructions: { text: 'a'.repeat(400), provenance: { type: 'custom' } } }),
    row(1, 'event_msg', { type: 'task_started', turn_id: 't1' }),
    row(2, 'response_item', { type: 'additional_tools', tools: [{ name: 't', description: 'd'.repeat(1_200) }] }),
    row(3, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'u'.repeat(400) }] }),
    row(4, 'response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'ls' }),
    row(5, 'response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'x'.repeat(2_000) }),
    count(6, 500, 600),
    row(7, 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }),
    count(8, 1_500, 2_200),
  ];
  await fs.writeFile(transcript, events.map((event) => `${JSON.stringify(event)}\n`).join(''));
  const table = asTable([]);
  const context = await createSessionDetails().context({ id: 's1', host: 'local', provider: 'codex' }, [{ table }], new Map([[table, { id: transcript }]]));
  assert.equal(context.latest.tokens, 1_500);
  assert.equal(context.composition.tools, 900, 'deferred tool output attributes to the follow-up request instead of unattributed');
  assert.equal(context.composition.unattributed ?? 0, 0);
  assert.ok(context.composition.injected > 0, 'additional_tools contributes to injected context');
  assert.equal(Object.values(context.composition).reduce((a, b) => a + b, 0), 1_500);
});

test('OpenCode context attributes multi-step growth, tool inputs, user files, and extra instruction blobs', { skip: !sqlite }, (t) => {
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE session_v2 (id TEXT, title TEXT, time_created INTEGER, fork_session_id TEXT);
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT, seq INTEGER);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, type TEXT, data TEXT);
    CREATE TABLE instruction_state (session_id TEXT, epoch_start INTEGER, initial_values TEXT, current_values TEXT);
    CREATE TABLE instruction_blob (hash TEXT, value TEXT);
  `);
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_2', 'Multi-step', started, null);
  const blob = db.prepare('INSERT INTO instruction_blob VALUES (?, ?)');
  blob.run('skills', JSON.stringify([{ text: 'k'.repeat(400) }]));
  blob.run('plugin', JSON.stringify('p'.repeat(400)));
  db.prepare('INSERT INTO instruction_state VALUES (?, ?, ?, ?)').run('ses_2', 1,
    JSON.stringify({ 'core/skill-guidance': 'skills', 'api/plugin': 'plugin' }), '{}');
  const add = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
  const part = db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?)');
  const assistant = (input) => JSON.stringify({ tokens: { input, output: 50, cache: { read: 0, write: 0 } } });
  add.run('u1', 'ses_2', 'user', started, JSON.stringify({ text: 'hi', files: [{ mime: 'image/png', data: 'abc' }] }), 1);
  add.run('a1', 'ses_2', 'assistant', started + 1, assistant(2_000), 2);
  part.run('a1', 'ses_2', 'tool', JSON.stringify({ state: { status: 'completed', input: { patch: 'x'.repeat(2_000) }, output: 'ok' } }));
  add.run('a2', 'ses_2', 'assistant', started + 2, assistant(5_000), 3);
  part.run('a2', 'ses_2', 'tool', JSON.stringify({ state: { status: 'error', input: { cmd: 'run' }, error: 'e'.repeat(1_000) } }));
  add.run('a3', 'ses_2', 'assistant', started + 3, assistant(6_000), 4);
  const context = readOpenCodeContext(db, 'ses_2');
  assert.equal(context.latest.tokens, 6_000);
  assert.equal(context.composition.messages, 1_501, 'user image attachment is counted');
  assert.equal(context.composition.injected, 200, 'skill-guidance and custom string instruction blobs are counted');
  assert.equal(context.composition.tools, 4_000, 'incremental tool gains attribute fully without bytes/4 drift');
  assert.equal(context.composition.unattributed, 299, 'only the first-turn hidden baseline remains unattributed');
  assert.equal(Object.values(context.composition).reduce((a, b) => a + b, 0), 6_000);
});

test('Antigravity titles fall back to preview when title is empty', { skip: !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-agy-titles-'));
  const convDir = path.join(dir, 'conversations');
  await fs.mkdir(convDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sumDb = new sqlite.DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  try {
    sumDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT)');
    sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run('conv-1', 'Explicit title', 'Ignored preview');
    sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run('conv-2', '', 'Short preview');
    sumDb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run('conv-3', '', 'a'.repeat(80));
  } finally {
    sumDb.close();
  }
  const t1 = asTable([{ provider: 'antigravity', sessionId: 'conv-1', ts: started, output: 1 }]);
  const t2 = asTable([{ provider: 'antigravity', sessionId: 'conv-2', ts: started, output: 1 }]);
  const t3 = asTable([{ provider: 'antigravity', sessionId: 'conv-3', ts: started, output: 1 }]);
  const details = createSessionDetails();
  const files = [
    { id: path.join(convDir, 'conv-1.db'), table: t1 },
    { id: path.join(convDir, 'conv-2.db'), table: t2 },
    { id: path.join(convDir, 'conv-3.db'), table: t3 },
  ];
  const restored = await details.titles([files[1]], [], { selectedId: 'conv-2' });
  assert.deepEqual([...restored], [[sessionKey('antigravity', 'local', 'conv-2'), 'Short preview']]);
  const titles = await details.titles(files, []);
  assert.equal(titles.get(sessionKey('antigravity', 'local', 'conv-1')), 'Explicit title');
  assert.equal(titles.get(sessionKey('antigravity', 'local', 'conv-2')), 'Short preview');
  assert.equal(titles.get(sessionKey('antigravity', 'local', 'conv-3')), `${'a'.repeat(19)}…`);
});

test('Claude titles fall back to transcript custom-title, summary, or first prompt when sessions-index is missing', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-claude-titles-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const f1 = path.join(dir, 's1.jsonl');
  const f2 = path.join(dir, 's2.jsonl');
  const f3 = path.join(dir, 's3.jsonl');
  await fs.writeFile(f1, [
    { type: 'user', sessionId: 's1', message: { content: 'Initial prompt' } },
    { type: 'summary', sessionId: 's1', summary: 'Auto summary' },
    { type: 'custom-title', sessionId: 's1', customTitle: 'Renamed session' },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  await fs.writeFile(f2, [
    { type: 'user', sessionId: 's2', isMeta: true, message: { content: 'Injected meta' } },
    { type: 'user', sessionId: 's2', message: { content: [{ type: 'text', text: 'First real user prompt' }] } },
    { type: 'summary', sessionId: 's2', summary: 'Summary wins over prompt' },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  await fs.writeFile(f3, [
    { type: 'user', sessionId: 's3', isMeta: true, message: { content: 'Meta text' } },
    { type: 'user', sessionId: 's3', message: { content: [{ type: 'text', text: 'Fallback prompt title' }] } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  const files = [
    { id: f1, table: asTable([{ provider: 'claude', sessionId: 's1', ts: started, output: 1 }]) },
    { id: f2, table: asTable([{ provider: 'claude', sessionId: 's2', ts: started, output: 1 }]) },
    { id: f3, table: asTable([{ provider: 'claude', sessionId: 's3', ts: started, output: 1 }]) },
  ];
  const titles = await createSessionDetails().titles(files, []);
  assert.equal(titles.get(sessionKey('claude', 'local', 's1')), 'Renamed session');
  assert.equal(titles.get(sessionKey('claude', 'local', 's2')), 'Summary wins over prompt');
  assert.equal(titles.get(sessionKey('claude', 'local', 's3')), 'Fallback prompt tit…');
});

test('OpenCode session models split same model across different providers and resolve context window', { skip: !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-opencode-models-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'opencode.db');
  const db = new sqlite.DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, fork_session_id TEXT, time_created INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, data TEXT);
    `);
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_split', 'Split providers', null, started);
    const addMsg = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
    addMsg.run('u1', 'ses_split', 1, 'user', started, JSON.stringify({ text: 'hello' }));
    addMsg.run('a1', 'ses_split', 2, 'assistant', started + 1000, JSON.stringify({
      model: { id: 'gpt-6.2-sol', providerID: 'ag-oa' },
      tokens: { input: 300, output: 100, reasoning: 50, cache: { read: 550, write: 0 } },
    }));
    addMsg.run('a2', 'ses_split', 3, 'assistant', started + 2000, JSON.stringify({
      model: { id: 'gpt-6.2-sol', providerID: 'openai' },
      tokens: { input: 200, output: 50, reasoning: 0, cache: { read: 150, write: 0 } },
    }));
    addMsg.run('a3', 'ses_split', 4, 'assistant', started + 3000, JSON.stringify({
      model: { id: 'claude-opus-4-8', providerID: 'agentrouter' },
      tokens: { input: 400, output: 100, reasoning: 0, cache: { read: 1_500, write: 0 } },
    }));
  } finally {
    db.close();
  }
  const table = asTable([]);
  const files = new Map([[table, { id: file, table }]]);
  const summary = { id: 'ses_split', provider: 'opencode', host: 'local' };
  const details = createSessionDetails();
  const byModel = await details.models(summary, [{ table }], files);
  assert.deepEqual(
    byModel.map(({ model, provider, total }) => ({ model, provider, total })),
    [
      { model: 'claude-opus-4-8', provider: 'agentrouter', total: 2_000 },
      { model: 'gpt-6.2-sol', provider: 'ag-oa', total: 1_000 },
      { model: 'gpt-6.2-sol', provider: 'openai', total: 400 },
    ],
  );
  const context = await details.context(summary, [{ table }], files);
  assert.equal(context.latest.limit, 1_000_000, 'claude-opus-4-8 resolves to 1M context window');
});

test('Claude context resolves model context window including [1m] suffix', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-claude-limit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'claude.jsonl');
  const rows = [
    { type: 'user', uuid: 'u1', sessionId: 's1', timestamp: new Date(started).toISOString(), message: { content: 'hi' } },
    { type: 'assistant', sessionId: 's1', timestamp: new Date(started + 1000).toISOString(), message: { id: 'm1', model: 'claude-sonnet-4-5[1m]', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 } } },
  ];
  await fs.writeFile(transcript, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const table = asTable([]);
  const context = await createSessionDetails().context({ id: 's1', host: 'local', provider: 'claude' }, [{ table }], new Map([[table, { id: transcript }]]));
  assert.equal(context.latest.limit, 1_000_000);
});

test('OpenCode TPS falls back to generation duration when buffered proxy flushes in a burst', { skip: !sqlite }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-opencode-tps-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'opencode.db');
  const db = new sqlite.DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, fork_session_id TEXT, time_created INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, data TEXT);
    `);
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?)').run('ses_buf', 'Buffered proxy', null, started);
    const addMsg = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
    // Buffered response: 10s wait, 10ms flush for 500 tokens (naive stream TPS would be 50,000 tok/s; actual gen TPS ~50 tok/s).
    addMsg.run('a1', 'ses_buf', 1, 'assistant', started, JSON.stringify({
      time: { created: started, firstToken: started + 9_990, streamed: started + 10_000, completed: started + 10_200 },
      tokens: { input: 100, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
    }));
    // Normal short streaming response: 3s wait, 40ms stream for 5 tokens (125 tok/s, should NOT be flagged as buffered).
    addMsg.run('a2', 'ses_buf', 2, 'assistant', started + 20_000, JSON.stringify({
      time: { created: started + 20_000, firstToken: started + 23_000, streamed: started + 23_040, completed: started + 23_050 },
      tokens: { input: 100, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
    }));
  } finally {
    db.close();
  }
  const table = asTable([]);
  const files = new Map([[table, { id: file, table }]]);
  const summary = { id: 'ses_buf', provider: 'opencode', host: 'local' };
  const metrics = await createSessionDetails().performance(summary, [{ table }], files);
  assert.equal(metrics.speed.samples, 2);
  // (500 + 5) tokens / (10_000 + 40) ms = 50.2988... tok/s
  assert.ok(metrics.speed.value > 50 && metrics.speed.value < 51, `expected ~50.3 tok/s, got ${metrics.speed.value}`);
});
