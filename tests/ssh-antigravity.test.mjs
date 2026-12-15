import test from 'node:test';
import assert from 'node:assert/strict';
import { createAntigravitySshParser } from '../src/node/ssh-antigravity.mjs';
import { parseAntigravityListing, parseTitles } from '../src/node/ssh-script.mjs';
import { NameDict } from '../src/core/table.mjs';

const first = new Date(2026, 9, 1, 10).getTime();

function varint(value) {
  let n = value;
  const bytes = [];
  while (n >= 128) {
    bytes.push((n % 128) + 128);
    n = Math.floor(n / 128);
  }
  return Buffer.from([...bytes, n]);
}

function wire(...fields) {
  return Buffer.concat(fields.flatMap(([id, value]) => {
    if (typeof value === 'number') return [varint(id * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(id * 8 + 2), varint(bytes.length), bytes];
  }));
}

const stamp = (ms) => wire([1, ms / 1000]);
const usage = (id) => wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, id]);
const generation = (response, at) => wire([1, wire(
  [4, response],
  [19, 'gemini-4-hydrogen'],
  [9, wire([4, stamp(at)])],
  [11, wire([1, 5])],
  [12, wire([1, 1])],
)]);

test('remote Antigravity parser decodes streamed metadata, updates and restores state', () => {
  const names = new NameDict();
  const sessionId = 'e9d4881f-16c2-45cf-a930-d7b709acd99d';
  const parser = createAntigravitySshParser({ host: 'ssh:H20', names, sessionId });
  const cwd = '/home/me/example-project';
  const meta = wire([1, wire([1, 'file:///home/me/example-project'])], [2, stamp(first)]);
  const lines = [
    JSON.stringify({ m: meta.toString('base64'), time: first }),
    JSON.stringify({ g: 1, d: generation(usage('one'), first).toString('base64') }),
    JSON.stringify({ g: 2, d: null }),
    JSON.stringify({ s: 1, d: null }),
  ];
  const joined = `${lines.join('\n')}\n`;
  parser.push(joined.slice(0, 37));
  parser.push(joined.slice(37));
  const result = parser.finish();
  assert.equal(result.table.length, 1);
  assert.equal(result.skipped, 1, 'the oversized/missing metadata row is skipped');
  assert.deepEqual(result.table.toRecords().map((row) => ({
    provider: row.provider, model: row.model, host: row.host, project: row.project,
    sessionId: row.sessionId, cwd: row.cwd, input: row.input, output: row.output, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite,
  })), [{
    provider: 'antigravity', model: 'gemini-4-hydrogen', host: 'ssh:H20', project: 'example-project',
    sessionId, cwd, input: 100, output: 20, cacheRead: 50, cacheWrite: 7,
  }]);
  assert.match(result.performance.keys().next().value, /antigravity/);

  const restored = createAntigravitySshParser({ host: 'ssh:H20', names, sessionId, state: JSON.parse(JSON.stringify(parser.state())) });
  assert.equal(restored.table().length, 1);
  assert.equal(restored.table().toRecords()[0].host, 'ssh:H20');
});

test('parseAntigravityListing reads UUID databases and parseTitles keeps Antigravity titles', () => {
  const text = [
    '\x1eA\t100:200|101:300\t/home/me/.gemini/antigravity-cli/conversations/e9d4881f-16c2-45cf-a930-d7b709acd99d.db',
    '\x1eO\tno\t/home/me/.local/share/opencode/opencode.db',
    '\x1eT\t{"provider":"antigravity","source":"db","id":"e9d4881f-16c2-45cf-a930-d7b709acd99d","title":"会话标题"}',
    '\x1eE',
  ].join('\n');
  assert.deepEqual(parseAntigravityListing(text), [{
    kind: 'antigravity',
    path: '/home/me/.gemini/antigravity-cli/conversations/e9d4881f-16c2-45cf-a930-d7b709acd99d.db',
    size: 0,
    key: '100:200|101:300',
  }]);
  assert.equal(parseTitles(text).get('antigravity\x00e9d4881f-16c2-45cf-a930-d7b709acd99d'), '会话标题');
});
