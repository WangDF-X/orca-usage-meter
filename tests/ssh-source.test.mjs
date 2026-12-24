import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createSshSource, explain, sshArgs } from '../src/node/ssh-source.mjs';
import { parseListing, parseTitles, createReadParser } from '../src/node/ssh-script.mjs';
import { sessionKey } from '../src/core/sessions.mjs';
import { parseCodexTranscript } from '../src/core/records.mjs';
import { mergeTables } from '../src/core/record-store.mjs';
import { encodeTable } from '../src/core/table-codec.mjs';
import { tableFromRecords } from '../src/core/table.mjs';

const isWin = process.platform === 'win32';
const TS = new Date().toISOString();

function claudeLine(id, { big = false, cwd = '/home/me/proj', output = 5 } = {}) {
  const content = big ? [{ type: 'text', text: 'x'.repeat(5000) + ' "usage":{"fake":1} ' }] : [{ type: 'text', text: 'hi' }];
  return JSON.stringify({
    parentUuid: null,
    message: { model: 'claude-opus-5-5', id, type: 'message', role: 'assistant', content, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: output, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 } },
    requestId: 'r',
    type: 'assistant',
    timestamp: TS,
    cwd,
    sessionId: 'sess',
  });
}

async function fixture(t) {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'ssh-src-'));
  t.after(() => fsp.rm(home, { recursive: true, force: true }));
  const proj = path.join(home, '.claude', 'projects', '-home-me-proj');
  const codex = path.join(home, '.codex', 'sessions', '2026', '11', '03');
  await fsp.mkdir(proj, { recursive: true });
  await fsp.mkdir(codex, { recursive: true });
  return { home, proj, codex };
}

// Runs the real remote script with the local sh, as if `ssh host sh -s` had connected.
function localSource(home, extra = {}) {
  const calls = [];
  const source = createSshSource({
    host: 'box',
    command: () => ['sh', ['-s']],
    env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', XDG_CONFIG_HOME: path.join(home, '.config') },
    spawn: (cmd, args, opts) => {
      const child = spawn(cmd, args, opts);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (script) => {
        calls.push(script);
        return end(script);
      };
      return child;
    },
    ...extra,
  });
  return { source, calls };
}

test('sshArgs never allows prompts and ends option parsing before the host', () => {
  const a = sshArgs('dev-box');
  assert.ok(a.includes('BatchMode=yes'));
  assert.equal(a[a.indexOf('--') + 1], 'dev-box');
  const withPort = sshArgs('dev-box', { port: 2222 });
  assert.equal(withPort[withPort.indexOf('-p') + 1], '2222');
  assert.ok(withPort.indexOf('-p') < withPort.indexOf('--'));
  assert.throws(() => createSshSource({ host: '-oProxyCommand=evil' }), /invalid SSH host/);
  assert.throws(() => createSshSource({ host: 'dev-box', port: 0 }), /invalid SSH port/);
  assert.throws(() => createSshSource({ host: 'dev-box', port: 70000 }), /invalid SSH port/);
});

test('remote script lists and reads Claude and Codex transcripts', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  await fsp.writeFile(path.join(fx.proj, 's1.jsonl'), [claudeLine('m1'), JSON.stringify({ type: 'user', message: { content: 'x' } }), claudeLine('m2', { big: true })].join('\n') + '\n');
  await fsp.writeFile(
    path.join(fx.codex, 'rollout.jsonl'),
    [
      JSON.stringify({ type: 'session_meta', timestamp: TS, payload: { id: 'real-codex-session', cwd: '/srv/api' } }),
      JSON.stringify({ type: 'turn_context', timestamp: TS, payload: { model: 'gpt-6-sol' } }),
      JSON.stringify({ type: 'event_msg', timestamp: TS, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 }, total_token_usage: { input_tokens: 10, total_tokens: 13 } } } }),
    ].join('\n') + '\n',
  );
  const { source } = localSource(fx.home);
  const { records: table, status } = await source.scan();
  const records = table.toRecords();
  assert.equal(status.state, 'ok', status.message);
  assert.equal(status.files, 2);
  const claude = records.filter((r) => r.provider === 'claude');
  const codex = records.filter((r) => r.provider === 'codex');
  assert.equal(claude.length, 2);
  assert.equal(codex.length, 1);
  assert.ok(records.every((r) => r.host === 'ssh:box'));
  assert.deepEqual([codex[0].input, codex[0].cacheRead, codex[0].output, codex[0].model], [6, 4, 3, 'gpt-6-sol']);
  assert.equal(JSON.parse(codex[0].key)[2], 'real-codex-session', 'the remote reader keeps the session_meta id');
  const big = claude.find((r) => r.key?.startsWith('m2'));
  assert.equal(big.output, 5, 'a slimmed line keeps its real usage, not the fake one in content');
});

test('remote Codex titles come from session_index.jsonl and reach the source result', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const id = '01a24a47-bae4-7a73-b3fc-7aa02c93ea42';
  await fsp.writeFile(path.join(fx.codex, 'rollout.jsonl'), `${JSON.stringify({ type: 'session_meta', timestamp: TS, payload: { id, cwd: '/srv/api' } })}\n`);
  await fsp.writeFile(path.join(fx.home, '.codex', 'session_index.jsonl'), `${JSON.stringify({ id, thread_name: 'Previous title' })}\n${JSON.stringify({ id, thread_name: '集成 Codex 到 Orca' })}\n`);
  const { source } = localSource(fx.home);
  const result = await source.scan();
  assert.equal(result.titles.get(sessionKey('codex', 'ssh:box', id)), '集成 Codex 到 Orca');
});

test('remote script reads OpenCode databases and their titles', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const dir = path.join(fx.home, '.local', 'share', 'opencode');
  await fsp.mkdir(dir, { recursive: true });
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite unavailable');
    return;
  }
  const db = new DatabaseSync(path.join(dir, 'opencode.db'));
  try {
    db.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, fork_session_id TEXT, time_created INTEGER NOT NULL, title TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    `);
    db.prepare('INSERT INTO session_v2 (id, directory, fork_session_id, time_created, title) VALUES (?, ?, NULL, ?, ?)').run('ses_remote', '/home/me/app', Date.now(), '远程 OpenCode 会话');
    db.prepare('INSERT INTO session_message (id, session_id, type, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?)').run(
      'msg_remote', 'ses_remote', 'assistant', Date.now(), 100,
      JSON.stringify({ model: { id: 'glm-5', providerID: 'opencode' }, tokens: { input: 12, output: 4, reasoning: 1, cache: { read: 5, write: 0 } } }),
    );
  } finally {
    db.close();
  }
  const { source } = localSource(fx.home);
  try {
    const result = await source.scan();
    const records = result.records.toRecords();
    assert.equal(result.status.state, 'ok', result.status.message);
    assert.equal(records.length, 1);
    assert.deepEqual([records[0].provider, records[0].model, records[0].host, records[0].sessionId], ['opencode', 'opencode/glm-5', 'ssh:box', 'ses_remote']);
    assert.deepEqual([records[0].input, records[0].output, records[0].cacheRead], [12, 5, 5]);
    assert.equal(result.titles.get(sessionKey('opencode', 'ssh:box', 'ses_remote')), '远程 OpenCode 会话');
  } finally {
    await source.close();
  }
});

test('remote script reads Antigravity conversations and titles', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const dir = path.join(fx.home, '.gemini', 'antigravity-cli', 'conversations');
  await fsp.mkdir(dir, { recursive: true });
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite unavailable');
    return;
  }
  const sessionId = 'e9d4881f-16c2-45cf-a930-d7b709acd99d';
  const first = new Date(2026, 9, 1, 10).getTime();
  const varint = (value) => {
    let n = value;
    const bytes = [];
    while (n >= 128) {
      bytes.push((n % 128) + 128);
      n = Math.floor(n / 128);
    }
    return Buffer.from([...bytes, n]);
  };
  const wire = (...fields) => Buffer.concat(fields.flatMap(([id, value]) => {
    if (typeof value === 'number') return [varint(id * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(id * 8 + 2), varint(bytes.length), bytes];
  }));
  const stamp = (ms) => wire([1, ms / 1000]);
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response-1']);
  const generation = wire([1, wire(
    [4, usage],
    [19, 'gemini-4-hydrogen'],
    [9, wire([4, stamp(first)])],
    [11, wire([1, 5])],
    [12, wire([1, 1])],
  )]);
  const metadata = wire([1, wire([1, 'file:///home/me/example-project'])], [2, stamp(first)]);
  const db = new DatabaseSync(path.join(dir, `${sessionId}.db`));
  try {
    db.exec(`
      CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY, data BLOB);
    `);
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', metadata);
    db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, generation);
  } finally {
    db.close();
  }
  const summaries = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  try {
    summaries.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT)');
    summaries.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?)').run(sessionId, '远程 Antigravity 会话', 'preview');
  } finally {
    summaries.close();
  }
  const { source } = localSource(fx.home);
  try {
    const result = await source.scan();
    const records = result.records.toRecords();
    assert.equal(result.status.state, 'ok', result.status.message);
    assert.equal(records.length, 1);
    assert.deepEqual([records[0].provider, records[0].model, records[0].host, records[0].project, records[0].sessionId], ['antigravity', 'gemini-4-hydrogen', 'ssh:box', 'example-project', sessionId]);
    assert.deepEqual([records[0].input, records[0].output, records[0].cacheRead, records[0].cacheWrite], [100, 20, 50, 7]);
    assert.equal(result.titles.get(sessionKey('antigravity', 'ssh:box', sessionId)), '远程 Antigravity 会话');
  } finally {
    await source.close();
  }
});

test('parseTitles prefers the index over threads and keeps the latest index entry', () => {
  const lines = [
    '\x1eT\t{"source":"index","id":"a","title":"old"}',
    '\x1eT\t{"source":"index","id":"a","title":"new"}',
    '\x1eT\t{"source":"threads","id":"a","title":"thread"}',
    '\x1eT\t{"source":"threads","id":"b","title":"from threads"}',
    '\x1eT\t{"id":"c","thread_name":"raw index line"}',
    '\x1eT\t{"provider":"opencode","source":"db","id":"ses_1","title":"First"}',
    '\x1eT\t{"provider":"opencode","source":"db","id":"ses_1","title":"Second"}',
  ].join('\n');
  assert.deepEqual([...parseTitles(lines)], [['codex\x00a', 'new'], ['codex\x00c', 'raw index line'], ['codex\x00b', 'from threads'], ['opencode\x00ses_1', 'First']]);
});

test('remote session details are fetched on demand and cached until the file key changes', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  await fsp.writeFile(file, `${claudeLine('m1')}\n`);
  const { source, calls } = localSource(fx.home);
  t.after(() => source.close());
  await source.scan();
  const before = calls.length;
  const first = await source.detail({ provider: 'claude', id: 'sess', paths: [file] });
  assert.equal(first.provider, 'claude');
  assert.equal(first.files[0].rows.filter((row) => row.type === 'assistant').length, 1);
  assert.equal(calls.length, before + 1);
  await source.detail({ provider: 'claude', id: 'sess', paths: [file] });
  assert.equal(calls.length, before + 1, 'an unchanged session reuses the cached detail reply');
  await fsp.appendFile(file, `${claudeLine('m2')}\n`);
  await source.scan({ force: true });
  const afterScan = calls.length;
  const changed = await source.detail({ provider: 'claude', id: 'sess', paths: [file] });
  assert.equal(changed.files[0].rows.filter((row) => row.type === 'assistant').length, 2);
  assert.equal(calls.length, afterScan + 1);
});

test('remote title fallbacks resolve missing Codex and Claude titles once and persist them', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('node:sqlite unavailable');
    return;
  }
  const db = new DatabaseSync(path.join(fx.home, '.codex', 'state_5.sqlite'));
  try {
    db.exec('CREATE TABLE threads (id TEXT, name TEXT, title TEXT)');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('codex-missing', null, 'Recovered codex title');
  } finally {
    db.close();
  }
  const claudeFile = path.join(fx.proj, 'claude-missing.jsonl');
  await fsp.writeFile(claudeFile, `${JSON.stringify({
    type: 'user', sessionId: 'claude-missing', timestamp: TS, message: { content: 'truncate this local prompt please' },
  })}\n`);
  const cacheFile = path.join(fx.home, 'cache', 'ssh-box.json');
  const { source, calls } = localSource(fx.home, { cacheFile });
  await source.scan();
  const before = calls.length;
  const resolved = await source.resolveTitles({
    sessions: [
      { provider: 'codex', id: 'codex-missing' },
      { provider: 'claude', id: 'claude-missing' },
    ],
  });
  assert.equal(resolved.get(sessionKey('codex', 'ssh:box', 'codex-missing')), 'Recovered codex title');
  assert.equal(resolved.get(sessionKey('claude', 'ssh:box', 'claude-missing')), 'truncate this local…');
  assert.equal(calls.length, before + 1);
  const again = await source.resolveTitles({
    sessions: [
      { provider: 'codex', id: 'codex-missing' },
      { provider: 'claude', id: 'claude-missing' },
    ],
  });
  assert.equal(again.get(sessionKey('codex', 'ssh:box', 'codex-missing')), 'Recovered codex title');
  assert.equal(calls.length, before + 1, 'resolved titles are cached without another SSH request');
  await source.close();
  const restored = localSource(fx.home, { cacheFile });
  try {
    const result = await restored.source.scan();
    assert.equal(result.titles.get(sessionKey('codex', 'ssh:box', 'codex-missing')), 'Recovered codex title');
    assert.equal(result.titles.get(sessionKey('claude', 'ssh:box', 'claude-missing')), 'truncate this local…');
  } finally {
    await restored.source.close();
  }
});

test('appended lines are read from the stored offset; unchanged files are not read', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  await fsp.writeFile(file, claudeLine('m1') + '\n');
  await fsp.writeFile(path.join(fx.proj, 's2.jsonl'), claudeLine('k1') + '\n');
  const { source, calls } = localSource(fx.home);
  assert.equal((await source.scan()).records.length, 2);
  const size = (await fsp.stat(file)).size;
  await fsp.appendFile(file, claudeLine('m2') + '\n');
  calls.length = 0;
  const r = await source.scan({ force: true });
  assert.equal(r.records.length, 3);
  const read = calls[1];
  assert.match(read, new RegExp(`s1\\.jsonl' ${size} `), 'tail starts at the old size');
  assert.doesNotMatch(read, /s2\.jsonl/, 'unchanged file is not read');
  calls.length = 0;
  await source.scan({ force: true });
  assert.equal(calls.length, 1, 'nothing changed: listing only');
});

test('remote Codex copies keep the same event identity as local transcripts', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const transcript = [
    JSON.stringify({ type: 'session_meta', timestamp: TS, payload: { id: 'shared-session', cwd: '/srv/api' } }),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-sol', turn_id: 'shared-turn' } }),
    JSON.stringify({ type: 'event_msg', id: 'event-1', timestamp: TS, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, output_tokens: 3 } } } }),
  ].join('\n') + '\n';
  await fsp.writeFile(path.join(fx.codex, 'first.jsonl'), transcript);
  await fsp.writeFile(path.join(fx.codex, 'copied.jsonl'), transcript.replace('shared-session', 'resumed-session'));
  const { source } = localSource(fx.home);
  t.after(() => source.close());
  const remote = await source.scan();
  assert.equal(remote.records.length, 1, 'the copy under a new session id counts once');
  const local = tableFromRecords(parseCodexTranscript(transcript, { sessionId: 'different-file-name' }));
  const merged = mergeTables([local, remote.records]).toRecords();
  assert.equal(merged.length, 1, 'copying a transcript onto another source must not add usage');
  assert.equal(merged[0].input + merged[0].output, 13);
});

test('a half-written last line is held back and picked up once complete', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  const second = claudeLine('m2');
  await fsp.writeFile(file, claudeLine('m1') + '\n' + second.slice(0, 40));
  const { source } = localSource(fx.home);
  assert.equal((await source.scan()).records.length, 1);
  await fsp.appendFile(file, second.slice(40) + '\n');
  assert.equal((await source.scan({ force: true })).records.length, 2);
});

test('the per-host cache survives a restart and avoids re-reading', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  await fsp.writeFile(path.join(fx.proj, 's1.jsonl'), claudeLine('m1') + '\n');
  const cacheFile = path.join(fx.home, 'cache', 'ssh-box.json');
  const a = localSource(fx.home, { cacheFile });
  await a.source.scan();
  await a.source.flush();
  const b = localSource(fx.home, { cacheFile });
  const r = await b.source.scan();
  assert.equal(r.records.length, 1);
  assert.equal(b.calls.length, 1, 'listing only, no read');
});

test('lines appended before the first scan after a restart are counted', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  await fsp.writeFile(file, claudeLine('m1') + '\n');
  const cacheFile = path.join(fx.home, 'cache', 'ssh-box.json');
  const a = localSource(fx.home, { cacheFile });
  await a.source.scan();
  await a.source.flush();
  // The restored entry is tailed from its offset; its parser must exist before the lines arrive.
  await fsp.appendFile(file, claudeLine('m2') + '\n');
  const b = localSource(fx.home, { cacheFile });
  assert.equal((await b.source.scan()).records.length, 2);
  await fsp.appendFile(file, claudeLine('m3') + '\n');
  assert.equal((await b.source.scan({ force: true })).records.length, 3);
});

test('ssh failures become a readable error status and keep earlier records', async () => {
  let fail = false;
  const source = createSshSource({
    host: 'box',
    command: () => ['sh', ['-c', 'echo "Permission denied (publickey)." >&2; exit 255']],
    spawn,
  });
  const r = await source.scan();
  assert.equal(r.status.state, 'error');
  assert.match(r.status.message, /key or ssh-agent/);
  const missing = createSshSource({ host: 'box', command: () => ['definitely-not-ssh-xyz', []], spawn });
  const m = await missing.scan();
  assert.match(m.status.message, /ssh was not found/);
  assert.equal(fail, false);
});

for (const version of [3, 4]) {
  test(`a version ${version} SSH cache keeps Claude history offline and rereads Codex on reconnect`, { skip: isWin }, async (t) => {
    const fx = await fixture(t);
    await fsp.writeFile(path.join(fx.proj, 's1.jsonl'), claudeLine('cached-claude') + '\n');
    await fsp.writeFile(path.join(fx.codex, 'session.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cached-codex-session' } }),
      JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-sol', turn_id: 'cached-turn' } }),
      JSON.stringify({ type: 'event_msg', timestamp: TS, payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 10, output_tokens: 3 } } } }),
    ].join('\n') + '\n');
    const cacheFile = path.join(fx.home, 'ssh-cache.json');
    const before = localSource(fx.home, { cacheFile }).source;
    assert.equal((await before.scan()).records.length, 2);
    await before.close();
    const legacy = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
    await fsp.writeFile(cacheFile, JSON.stringify({ ...legacy, version }));
    const offline = localSource(fx.home, {
      cacheFile,
      command: () => [process.execPath, ['-e', 'process.stderr.write("Permission denied (publickey)."); process.exit(255)']],
    }).source;
    const failed = await offline.scan();
    assert.equal(failed.status.state, 'error');
    assert.deepEqual(failed.records.toRecords().map((r) => r.provider), ['claude']);
    await offline.close();
    const online = localSource(fx.home, { cacheFile });
    const restored = (await online.source.scan()).records.toRecords();
    assert.deepEqual(restored.map((r) => r.provider).sort(), ['claude', 'codex']);
    assert.equal(JSON.parse(restored.find((r) => r.provider === 'codex').key)[2], 'cached-turn');
    await online.source.close();
    assert.equal(JSON.parse(await fsp.readFile(cacheFile, 'utf8')).version, 5);
  });
}

test('explain maps common ssh errors', () => {
  assert.match(explain(new Error('ssh: Could not resolve hostname x: Name or service not known')), /Unknown host/);
  assert.match(explain(new Error('Host key verification failed.')), /Host key/);
});

test('parseListing rejects a cut-off listing; read parser frames files', () => {
  assert.equal(parseListing('\x1eF\tclaude\t10\t1.5\t/a.jsonl\n'), null);
  assert.deepEqual(parseListing('\x1eF\tclaude\t10\t1.5\t/a b.jsonl\n\x1eE\n'), [{ kind: 'claude', path: '/a b.jsonl', size: 10, key: '10:1.5' }]);
  const got = [];
  const p = createReadParser({ onLines: (f, t) => got.push(['L', f, t]), onDone: (f, n) => got.push(['D', f, n]) });
  p.push('\x1eB\t/a\nline1\nli');
  p.push('ne2\n\x1eN\t12\n\x1eB\t/b\n\x1eN\t0\n\x1eE\n');
  assert.deepEqual(got, [['L', '/a', 'line1\nline2\n'], ['D', '/a', 12], ['D', '/b', 0]]);
  assert.equal(p.end(), true);
});

test('host names: aliases and user@host are accepted; spaces and shell characters are not', () => {
  for (const ok of ['box', 'user@example.com', 'dev-1.internal', 'me@[::1]']) assert.doesNotThrow(() => createSshSource({ host: ok }), ok);
  for (const bad of ['a b', 'a;b', '$(x)', 'a`b`', '-p22', '', 'a@b@c']) assert.throws(() => createSshSource({ host: bad }), /invalid SSH host/, bad);
});

test('a file that shrank between listing and read is read whole on the next scan', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  await fsp.writeFile(file, [claudeLine('m1'), claudeLine('m2')].join('\n') + '\n');
  // Shrink the file after the listing ran but before the read, by wrapping the read command.
  let call = 0;
  const { source } = localSource(fx.home, {
    command: () => {
      call++;
      if (call === 2) return ['sh', ['-c', `printf '%s\\n' '${claudeLine('m1').replace(/'/g, "'\\''")}' > '${file}'; exec sh -s`]];
      return ['sh', ['-s']];
    },
  });
  const first = await source.scan();
  assert.equal(first.status.state, 'ok', first.status.message);
  const again = await source.scan({ force: true });
  assert.equal(again.records.length, 1, 'shrunk file was re-read from the start');
});

test('close() kills a running ssh and the source never writes its cache afterwards', { skip: isWin }, async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ssh-close-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, 'c.json');
  let killed = false;
  let spawned = false;
  const source = createSshSource({
    host: 'box',
    cacheFile,
    command: () => ['sh', ['-c', 'sleep 30']],
    spawn: (cmd, args, opts) => {
      const child = spawn(cmd, args, opts);
      spawned = true;
      const kill = child.kill.bind(child);
      child.kill = (...a) => {
        killed = true;
        return kill(...a);
      };
      return child;
    },
  });
  const running = source.scan();
  // Wait for the ssh stand-in to start; a slow machine may need longer than a fixed delay.
  for (let i = 0; i < 200 && !spawned; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(spawned, 'ssh stand-in started');
  const t0 = Date.now();
  await source.close();
  assert.ok(killed, 'ssh child was killed');
  assert.ok(Date.now() - t0 < 5000, 'close did not wait for the 30 s command');
  const r = await running;
  assert.equal(r.status.state, 'error');
  const after = (await source.scan()).records;
  assert.equal(after.length, 0);
});

test('codex reads only keep codex marker lines', async () => {
  const { readScript } = await import('../src/node/ssh-script.mjs');
  const s = readScript([{ path: '/x/r.jsonl', kind: 'codex', offset: 0, size: 10 }, { path: "/y/it's.jsonl", kind: 'claude', offset: 5, size: 9 }]);
  assert.match(s, /one '\/x\/r\.jsonl' 0 10 codex/);
  assert.match(s, /one '\/y\/it'\\''s\.jsonl' 5 9 claude/);
});

test('a display name replaces the address in ids, labels and error messages', async () => {
  const host = 'ec2-1-2-3-4.example.com';
  const source = createSshSource({ host, name: 'aws', command: () => ['sh', ['-c', `echo "ssh: Could not connect to ${host} port 22: boom" >&2; exit 255`]], spawn });
  assert.equal(source.id, 'ssh:aws');
  assert.equal(source.label, 'aws');
  const r = await source.scan();
  assert.equal(r.status.label, 'aws');
  assert.ok(!r.status.message.includes(host), r.status.message);
  assert.match(r.status.message, /aws/);
});

test('a file rewritten in place at a larger size is read from the start, not tailed', { skip: isWin }, async (t) => {
  const fx = await fixture(t);
  const file = path.join(fx.proj, 's1.jsonl');
  await fsp.writeFile(file, claudeLine('m1') + '\n');
  const { source } = localSource(fx.home);
  assert.equal((await source.scan()).records.length, 1);
  // Different, longer content: the byte before the old offset is no longer an LF.
  await fsp.writeFile(file, claudeLine('rewritten-1') + '\n' + claudeLine('rewritten-2') + '\n');
  const later = new Date(Date.now() + 5000);
  await fsp.utimes(file, later, later);
  await source.scan({ force: true });
  const keys = (await source.scan({ force: true })).records.toRecords().map((r) => r.key).sort();
  assert.ok(keys.length === 2 && keys.every((k) => k.startsWith('rewritten')), keys.join(', '));
});

test('the shell fallback also reports a rewritten file instead of tailing it', { skip: isWin }, async (t) => {
  const { readScript } = await import('../src/node/ssh-script.mjs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ssh-rewrite-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'r.jsonl');
  await fsp.writeFile(file, 'abcdefgh\nmore\n');
  const script = readScript([{ path: file, kind: 'claude', offset: 5, size: 14 }, { path: file, kind: 'claude', offset: 9, size: 14 }]).replace('if command -v python3 >/dev/null 2>&1; then', 'if false; then');
  const out = await new Promise((resolve, reject) => {
    const child = spawn('sh', ['-s']);
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.on('error', reject);
    child.on('close', () => resolve(text));
    child.stdin.end(script);
  });
  const done = out.split('\n').filter((l) => l.startsWith('\u001eN'));
  assert.deepEqual(done, ['\u001eN\t-1', '\u001eN\t5']);
});

test('stale Antigravity SSH cache entries without response-v2 prefix are reparsed once and deduplicated', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ssh-agy-cache-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, 'ssh-box.json');
  const parentId = '00000000-0000-4000-8000-000000000001';
  const childId = '00000000-0000-4000-8000-000000000002';
  const parentPath = `/home/me/.gemini/antigravity-cli/conversations/${parentId}.db`;
  const childPath = `/home/me/.gemini/antigravity-cli/conversations/${childId}.db`;
  const rawKey = '100:200|0:0';
  const at = 1800000000 * 1000;
  const legacyState = (sessionId, responses) => ({
    result: {
      table: encodeTable(tableFromRecords(responses.map((response) => ({
        key: JSON.stringify(['antigravity', sessionId, response]),
        ts: new Date(at).toISOString(),
        provider: 'antigravity',
        model: 'gemini-4-hydrogen',
        project: 'proj',
        sessionId,
        cwd: '/home/me/proj',
        host: 'ssh:box',
        input: 100,
        output: 20,
        cacheRead: 50,
        cacheWrite: 7,
        cacheWrite1h: 0,
      })))),
      performance: [],
      skipped: 0,
      approximate: 0,
      latestAt: at,
    },
  });
  await fsp.writeFile(cacheFile, JSON.stringify({
    version: 5,
    host: 'box',
    files: {
      [parentPath]: { key: rawKey, offset: 0, kind: 'antigravity', ctx: { sessionId: parentId }, state: legacyState(parentId, ['shared']) },
      [childPath]: { key: rawKey, offset: 0, kind: 'antigravity', ctx: { sessionId: childId }, state: legacyState(childId, ['shared', 'child-only']) },
    },
  }));

  const varint = (value) => {
    let n = value;
    const bytes = [];
    while (n >= 128) {
      bytes.push((n % 128) + 128);
      n = Math.floor(n / 128);
    }
    return Buffer.from([...bytes, n]);
  };
  const wire = (...fields) => Buffer.concat(fields.flatMap(([id, value]) => {
    if (typeof value === 'number') return [varint(id * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(id * 8 + 2), varint(bytes.length), bytes];
  }));
  const stamp = (ms) => wire([1, ms / 1000]);
  const meta = wire([1, wire([1, 'file:///home/me/proj'])], [2, stamp(at)]).toString('base64');
  const gen = (response) => wire([1, wire(
    [4, wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, response])],
    [19, 'gemini-4-hydrogen'],
    [9, wire([4, stamp(at)])],
  )]).toString('base64');

  const scripts = [];
  const fakeSpawn = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {};
    let script = '';
    proc.stdin.setEncoding('utf8');
    proc.stdin.on('data', (chunk) => { script += chunk; });
    proc.stdin.on('end', () => {
      scripts.push(script);
      const isListing = !script.includes(parentPath);
      if (isListing) {
        proc.stdout.end(`\x1eA\t${rawKey}\t${parentPath}\n\x1eA\t${rawKey}\t${childPath}\n\x1eE\n`);
      } else {
        const parentLines = [
          JSON.stringify({ m: meta, time: at }),
          JSON.stringify({ g: 1, d: gen('shared') }),
        ].join('\n');
        const childLines = [
          JSON.stringify({ m: meta, time: at }),
          JSON.stringify({ g: 1, d: gen('shared') }),
          JSON.stringify({ g: 2, d: gen('child-only') }),
        ].join('\n');
        proc.stdout.end(
          `\x1eB\t${parentPath}\n${parentLines}\n\x1eN\t0\n` +
          `\x1eB\t${childPath}\n${childLines}\n\x1eN\t0\n\x1eE\n`,
        );
      }
      queueMicrotask(() => proc.emit('close', 0));
    });
    return proc;
  };

  const first = createSshSource({ host: 'box', cacheFile, spawn: fakeSpawn, minIntervalMs: 0 });
  try {
    const res = await first.scan();
    assert.equal(res.status.state, 'ok', res.status.message);
    assert.equal(scripts.length, 2, 'stale Antigravity cache triggers one listing and one read');
    assert.equal(res.records.length, 2, 'shared history is deduplicated after reparsing');
    assert.deepEqual(
      res.records.toRecords().map((r) => JSON.parse(r.key).slice(0, 3)),
      [['antigravity', 'response', 'shared'], ['antigravity', 'response', 'child-only']],
    );
  } finally {
    await first.close();
  }

  const saved = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
  assert.equal(saved.files[parentPath].key, `response-v2:${rawKey}`);
  assert.equal(saved.files[childPath].key, `response-v2:${rawKey}`);

  const second = createSshSource({ host: 'box', cacheFile, spawn: fakeSpawn, minIntervalMs: 0 });
  try {
    const res = await second.scan();
    assert.equal(res.status.state, 'ok', res.status.message);
    assert.equal(scripts.length, 3, 'migrated cache skips reading unchanged Antigravity databases');
    assert.equal(res.records.length, 2);
  } finally {
    await second.close();
  }
});
