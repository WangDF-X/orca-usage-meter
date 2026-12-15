import test from 'node:test';
import assert from 'node:assert/strict';
import {
  searchSessionChoices,
  sessionChoices,
  sessionGroupChoices,
  sessionMachines,
  sessionProjects,
} from '../src/core/sessions.mjs';

test('session hierarchy groups by machine, then project, then session', () => {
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

  assert.deepEqual(sessionMachines(choices), [
    { host: 'local', sessions: 2, open: 1, projects: 1, latestAt: 300 },
    { host: 'ssh:H20', sessions: 2, open: 0, projects: 2, latestAt: 200 },
  ]);
  assert.deepEqual(sessionProjects(choices, 'ssh:H20'), [
    { host: 'ssh:H20', project: 'beta', sessions: 1, open: 0, latestAt: 200 },
    { host: 'ssh:H20', project: '', sessions: 1, open: 0, latestAt: 50 },
  ]);
  assert.deepEqual(sessionGroupChoices(choices, 'local', 'alpha').map((choice) => choice.key), [recent[2].key, recent[0].key]);
  assert.deepEqual(sessionGroupChoices(choices, 'ssh:H20', '').map((choice) => choice.key), [recent[3].key]);
  assert.deepEqual(sessionGroupChoices(choices, 'local', 'missing'), []);
});

test('hierarchy keeps JSON-safe finite timestamps and search still ranks open matches first', () => {
  const recent = [
    { key: '["claude","local","old"]', id: 'old', provider: 'claude', host: 'local', latestAt: -Infinity, project: '', model: '' },
    { key: '["codex","local","fix"]', id: 'fix', provider: 'codex', host: 'local', latestAt: 500, project: 'app', model: 'm' },
  ];
  const annotations = new Map([['["claude","local","old"]', { title: 'Fix old' }]]);
  const choices = sessionChoices(recent, annotations, new Map());
  assert.deepEqual(sessionMachines(choices), [{ host: 'local', sessions: 2, open: 1, projects: 2, latestAt: 500 }]);
  assert.deepEqual(sessionProjects(choices, 'local'), [
    { host: 'local', project: 'app', sessions: 1, open: 0, latestAt: 500 },
    { host: 'local', project: '', sessions: 1, open: 1, latestAt: null },
  ]);
  const found = searchSessionChoices(recent, annotations, 'fix', 0, new Map()).choices;
  assert.deepEqual(found.map(({ key, open, title }) => ({ key, open, title })), [
    { key: recent[0].key, open: true, title: 'Fix old' },
    { key: recent[1].key, open: false, title: '' },
  ]);
});
