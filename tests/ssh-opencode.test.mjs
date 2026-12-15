import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpencodeSshParser } from '../src/node/ssh-opencode.mjs';
import { parseOpencodeListing, parseTitles } from '../src/node/ssh-script.mjs';
import { NameDict } from '../src/core/table.mjs';

const T = Date.UTC(2026, 11, 1, 10, 0, 0);

test('remote OpenCode parser adds and updates rows and restores its cursor/table state', () => {
  const names = new NameDict();
  const parser = createOpencodeSshParser({ host: 'ssh:H20', names });
  const row = (over = {}) => JSON.stringify({
    i: 'msg_1', s: 'ses_1', t: T, u: 100, m: 'deepseek-v4.1-flash', p: 'opencode',
    in: 10, out: 5, r: 2, cr: 3, cw: 1, d: '/home/lusong/project/app', ...over,
  });
  parser.push(`${row()}\n${row({ u: 200, in: 20, out: 7, r: 0, cr: 0, cw: 0 })}\n`);
  const records = parser.table().toRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0].host, 'ssh:H20');
  assert.equal(records[0].provider, 'opencode');
  assert.equal(records[0].model, 'opencode/deepseek-v4.1-flash');
  assert.equal(records[0].sessionId, 'ses_1');
  assert.deepEqual([records[0].input, records[0].output, records[0].cacheRead, records[0].cacheWrite], [20, 7, 0, 0]);
  assert.equal(records[0].cwd, '/home/lusong/project/app');
  assert.equal(parser.cursor(), 200);

  const restored = createOpencodeSshParser({ host: 'ssh:H20', names, state: JSON.parse(JSON.stringify(parser.state())) });
  assert.equal(restored.table().length, 1);
  assert.equal(restored.cursor(), 200);
  // The first boundary row after a restore replaces its table row once, then a duplicate update is skipped.
  restored.push(`${row({ u: 200, in: 20, out: 7, r: 0, cr: 0, cw: 0 })}\n`);
  restored.push(`${row({ u: 200, in: 20, out: 7, r: 0, cr: 0, cw: 0 })}\n`);
  assert.equal(restored.table().length, 1);
  restored.push(`${row({ u: 300, out: 99, r: 0 })}\n`);
  const next = restored.table().toRecords();
  assert.equal(next.length, 1);
  assert.equal(next[0].output, 99);
  assert.equal(restored.cursor(), 300);
});

test('parseOpencodeListing reads the db/wal stat key and path', () => {
  const text = [
    '\x1eO\t100:200|101:300\t/home/me/.local/share/opencode/opencode.db',
    '\x1eO\tbad',
    '\x1eF\tclaude\t10\t1.0\t/a.jsonl',
    '\x1eE',
  ].join('\n');
  assert.deepEqual(parseOpencodeListing(text), [
    { kind: 'opencode', path: '/home/me/.local/share/opencode/opencode.db', size: 0, key: '100:200|101:300' },
  ]);
});

test('parseTitles keeps Codex and OpenCode titles in separate provider namespaces', () => {
  const text = [
    '\x1eT\t{"id":"codex-id","thread_name":"Codex title"}',
    '\x1eT\t{"provider":"opencode","source":"db","id":"ses_1","title":"OpenCode title"}',
  ].join('\n');
  const titles = parseTitles(text);
  assert.equal(titles.get('codex\x00codex-id'), 'Codex title');
  assert.equal(titles.get('opencode\x00ses_1'), 'OpenCode title');
});
