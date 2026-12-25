import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionIndex, searchSessionChoices, sessionChoices, sessionKey, sessionWorkspaceChoices } from '../src/core/sessions.mjs';
import { asTable } from '../src/core/table.mjs';

test('workspace choices keep open agents first and search ranks open matches first', () => {
  const recent = [
    { key: '["claude","local","a"]', id: 'a', provider: 'claude', host: 'local', latestAt: 300, project: 'alpha', model: 'm' },
    { key: '["opencode","ssh:H20","b"]', id: 'b', provider: 'opencode', host: 'ssh:H20', latestAt: 200, project: 'beta', model: 'm' },
    { key: '["codex","local","c"]', id: 'c', provider: 'codex', host: 'local', latestAt: 100, project: 'alpha', model: 'm' },
    { key: '["claude","ssh:H20","d"]', id: 'd', provider: 'claude', host: 'ssh:H20', latestAt: 50, project: '', model: 'm' },
  ];
  const annotations = new Map([['["codex","local","c"]', { title: 'Open C' }]]);
  const titles = new Map([['["claude","local","a"]', 'A title']]);
  const choices = sessionChoices(recent, annotations, titles);
  assert.deepEqual(choices.map(({ key, title, open }) => ({ key, title, open })), [
    { key: recent[0].key, title: 'A title', open: false },
    { key: recent[1].key, title: '', open: false },
    { key: recent[2].key, title: 'Open C', open: true },
    { key: recent[3].key, title: '', open: false },
  ]);
  assert.deepEqual(sessionWorkspaceChoices(choices).map((choice) => choice.key), [
    recent[2].key,
    recent[0].key,
    recent[1].key,
    recent[3].key,
  ]);
});

test('workspace choices sort missing timestamps last and search still ranks open matches first', () => {
  const recent = [
    { key: '["claude","local","old"]', id: 'old', provider: 'claude', host: 'local', latestAt: -Infinity, project: '', model: '' },
    { key: '["codex","local","fix"]', id: 'fix', provider: 'codex', host: 'local', latestAt: 500, project: 'app', model: 'm' },
  ];
  const annotations = new Map([['["claude","local","old"]', { title: 'Fix old' }]]);
  const choices = sessionChoices(recent, annotations, new Map());
  assert.deepEqual(sessionWorkspaceChoices(choices).map((choice) => choice.key), [recent[0].key, recent[1].key]);
  const found = searchSessionChoices(recent, annotations, 'fix', 0, new Map()).choices;
  assert.deepEqual(found.map(({ key, open, title }) => ({ key, open, title })), [
    { key: recent[0].key, open: true, title: 'Fix old' },
    { key: recent[1].key, open: false, title: '' },
  ]);
});

test('session index remembers the latest non-empty cwd for workspace filtering', () => {
  const index = createSessionIndex();
  const first = sessionKey('claude', 'local', 's1');
  const second = sessionKey('claude', 'local', 's2');
  const outOfOrder = sessionKey('claude', 'local', 's3');
  index.update([asTable([
    { provider: 'claude', ts: '2026-10-01T09:00:00Z', model: 'm', project: 'alpha', sessionId: 's1', cwd: '/work/a', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-02T09:00:00Z', model: 'm', project: 'alpha', sessionId: 's1', cwd: '/work/b', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-03T09:00:00Z', model: 'm', project: 'alpha', sessionId: 's1', cwd: '', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-01T09:00:00Z', model: 'm', project: 'beta', sessionId: 's2', cwd: '', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-03T09:00:00Z', model: 'm', project: 'gamma', sessionId: 's3', cwd: '', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-02T09:00:00Z', model: 'm', project: 'gamma', sessionId: 's3', cwd: '/work/latest-non-empty', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'claude', ts: '2026-10-01T09:00:00Z', model: 'm', project: 'gamma', sessionId: 's3', cwd: '/work/older', host: 'local', input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
  ])]);
  assert.equal(index.cwdOf(first), '/work/b', 'the latest non-empty cwd wins');
  assert.equal(index.cwdOf(second), '', 'sessions without cwd stay unattributed');
  assert.equal(index.cwdOf(outOfOrder), '/work/latest-non-empty', 'an out-of-order empty newest row does not hide an older cwd');
  assert.equal(index.cwdOf('missing'), '');
});
