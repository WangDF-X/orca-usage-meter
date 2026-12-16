import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport } from '../src/core/report.mjs';
import { buildWorkspaceReport, createWorkspaceMatcher, normalizeWorkspacePath } from '../src/core/workspaces.mjs';

const NOW = new Date(2026, 10, 3, 15, 30);
const ago = (days, hour = 12) => new Date(2026, 10, 3 - days, hour);

function rec(date, over = {}) {
  return {
    provider: 'claude',
    ts: date.toISOString(),
    model: 'claude-opus-5-5',
    project: 'app',
    sessionId: 's1',
    cwd: '/work/app',
    input: 1_000_000,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    ...over,
  };
}

const app = { id: 'w-app', name: 'main', kind: 'worktree', path: '/work/app', branch: 'main', project: 'app', projectId: 'p-app', hostId: null };
const appWt = { id: 'w-wt', name: 'feature', kind: 'worktree', path: '/work/app-wt', branch: 'feature', project: 'app', projectId: 'p-app', hostId: null };
const other = { id: 'w-other', name: 'site', kind: 'folder', path: '/work/site', branch: null, project: 'site', projectId: null, hostId: null };
const build = (records, extra = {}) => buildWorkspaceReport(records, { range: '7d', now: NOW, workspaces: [app, appWt, other], ...extra });

test('projects group their workspaces, and attributed plus unattributed matches the global report', () => {
  const records = [
    rec(ago(0), { cwd: '/work/app/src', input: 400_000 }),
    rec(ago(1), { cwd: '/work/app-wt', sessionId: 's2', input: 300_000 }),
    rec(ago(1), { cwd: '/somewhere/else', project: 'scratch', sessionId: 's3', input: 200_000 }),
    rec(ago(2), { cwd: '', project: '', sessionId: 's4', input: 100_000 }),
  ];
  const r = build(records);
  assert.deepEqual(r.projects.map((p) => [p.name, p.workspaceCount, p.turns]), [['app', 2, 2], ['site', 1, 0]]);
  assert.equal(r.projects[0].workspaces.map((w) => w.name).join(','), 'main,feature');
  assert.equal(r.workspaceCount, 3);
  assert.equal(r.unattributed.totals.turns, 2);
  assert.equal(r.totals.turns, 4);
  assert.equal(r.attributed.turns, 2);
  const global = buildReport(records, { range: '7d', now: NOW });
  assert.equal(r.totals.total, global.totals.total);
  assert.equal(r.totals.costUsd, global.totals.costUsd);
  assert.equal(r.totals.sessions, global.totals.sessions);
  assert.equal(r.totals.turns, global.totals.turns);
  assert.equal(r.totals.hasUnpriced, global.totals.hasUnpriced);
});

test('the deepest workspace wins and a path only matches at a segment boundary', () => {
  const nested = { ...appWt, id: 'w-nested', path: '/work/app-wt/vendor/lib', name: 'vendor' };
  const matcher = createWorkspaceMatcher([app, appWt, nested]);
  assert.equal(matcher('/work/app-wt/vendor/lib/src')?.id, 'w-nested');
  assert.equal(matcher('/work/app-wt/src')?.id, 'w-wt');
  assert.equal(matcher('/work/app-wt-extra/x'), null);
  assert.equal(matcher('/work/app'), app);
  assert.equal(matcher('/work/application'), null);
  assert.equal(matcher(''), null);
  assert.equal(matcher(undefined), null);
});

test('path matching folds case only when asked', () => {
  assert.equal(normalizeWorkspacePath('C:\\Work\\App\\'), 'C:/Work/App');
  assert.equal(createWorkspaceMatcher([app])('/WORK/APP'), null);
  assert.equal(createWorkspaceMatcher([app], { caseInsensitive: true })('/WORK/APP/')?.id, 'w-app');
  const r = build([rec(ago(0), { cwd: 'C:\\Work\\App\\src' })], { workspaces: [{ ...app, path: 'C:\\Work\\App' }], caseInsensitive: true });
  assert.equal(r.projects.length, 1);
});

test('a root or bare drive is never a workspace root', () => {
  const root = { id: 'root', name: 'root', kind: 'folder', path: '/' };
  const drive = { id: 'c', name: 'c', kind: 'folder', path: 'C:' };
  const matcher = createWorkspaceMatcher([root, drive]);
  assert.equal(matcher('/work/app'), null);
  assert.equal(matcher('C:/work/app'), null);
});

test('an archived workspace keeps its history and is flagged in its project', () => {
  const archived = { ...appWt, archived: true };
  const r = build([
    rec(ago(0), { cwd: '/work/app' }),
    rec(ago(1), { cwd: '/work/app-wt', sessionId: 's2' }),
  ], { workspaces: [app, archived] });
  assert.equal(r.projects.length, 1);
  assert.equal(r.projects[0].archived, false);
  assert.equal(r.projects[0].archivedWorkspaceCount, 1);
  assert.equal(r.projects[0].workspaces.find((w) => w.name === 'feature').archived, true);
  assert.equal(r.archivedWorkspaceCount, 1);
});

test('a project with only archived workspaces is marked archived', () => {
  const r = build([rec(ago(0), { cwd: '/work/app-wt' })], { workspaces: [{ ...appWt, archived: true }] });
  assert.equal(r.projects[0].archived, true);
});

test('daily series are zero-filled and carry priced cost', () => {
  const r = build([rec(ago(0), { cwd: '/work/app', input: 1_000_000, output: 0 })]);
  assert.equal(r.projects[0].daily.length, 7);
  assert.deepEqual(r.projects[0].daily.slice(-2).map((d) => [d.total > 0, d.costUsd]), [[false, 0], [true, 4]]);
  const unpriced = build([rec(ago(0), { cwd: '/work/app', model: 'mystery-model' })]);
  assert.equal(unpriced.projects[0].daily.at(-1).costUsd, 0);
  assert.equal(unpriced.projects[0].hasUnpriced, true);
});

test('each workspace carries its own daily series and model ranking', () => {
  const r = build([
    rec(ago(0), { cwd: '/work/app', input: 900_000 }),
    rec(ago(1), { cwd: '/work/app-wt', sessionId: 's2', provider: 'codex', model: 'gpt-5-codex', input: 100_000 }),
  ]);
  const main = r.projects[0].workspaces.find((workspace) => workspace.id === 'w-app');
  const feature = r.projects[0].workspaces.find((workspace) => workspace.id === 'w-wt');
  assert.equal(main.daily.length, 7);
  assert.equal(main.daily.at(-1).total, 900_000);
  assert.deepEqual(main.models.map((model) => [model.model, model.share]), [['claude-opus-5-5', 1]]);
  assert.equal(feature.daily.length, 7);
  assert.equal(feature.daily.at(-2).total, 100_000);
  assert.deepEqual(feature.models.map((model) => [model.model, model.share]), [['gpt-5-codex', 1]]);
});

test('one-day reports carry 24 hourly buckets for projects and workspaces', () => {
  const late = new Date(2026, 10, 3, 23, 30);
  const records = [
    rec(new Date(2026, 10, 3, 9, 15), { cwd: '/work/app', input: 400_000 }),
    rec(new Date(2026, 10, 3, 14, 5), { cwd: '/work/app', input: 300_000 }),
    rec(new Date(2026, 10, 3, 14, 30), { cwd: '/work/app-wt', sessionId: 's2', input: 200_000 }),
    rec(new Date(2026, 10, 3, 22, 0), { cwd: '/somewhere/else', project: 'scratch', sessionId: 's3', input: 100_000 }),
  ];
  const options = { range: '1d', now: late, workspaces: [app, appWt, other] };
  const report = buildWorkspaceReport(records, options);
  const project = report.projects.find((entry) => entry.name === 'app');
  assert.equal(project.hourly.length, 24);
  assert.equal(project.hourly[9], 400_000);
  assert.equal(project.hourly[14], 500_000);
  assert.equal(project.hourly[15], 0);
  const main = project.workspaces.find((workspace) => workspace.id === 'w-app');
  const feature = project.workspaces.find((workspace) => workspace.id === 'w-wt');
  assert.equal(main.hourly[9], 400_000);
  assert.equal(main.hourly[14], 300_000);
  assert.equal(feature.hourly[14], 200_000);
  assert.equal(main.hourly.length, 24);
  assert.deepEqual(report.projects.find((entry) => entry.name === 'site').hourly, new Array(24).fill(0));
  const week = build(records, { now: late });
  assert.equal('hourly' in week.projects.find((entry) => entry.name === 'app'), false);
  const custom = buildWorkspaceReport(records, {
    range: 'custom', startDate: '2026-11-03', endDate: '2026-11-03', now: late, workspaces: [app, appWt, other],
  });
  assert.equal(custom.projects.find((entry) => entry.name === 'app').hourly[14], 500_000);
});

test('models and agents are ranked inside a project with their share of it', () => {
  const r = build([
    rec(ago(0), { cwd: '/work/app', model: 'claude-opus-5-5', input: 900_000 }),
    rec(ago(0), { cwd: '/work/app', provider: 'codex', model: 'gpt-5-codex', input: 100_000, sessionId: 's2' }),
  ]);
  const project = r.projects[0];
  assert.deepEqual(project.models.map((m) => m.model), ['claude-opus-5-5', 'gpt-5-codex']);
  assert.equal(project.models[0].share, 0.9);
  assert.equal(project.models[0].provider, 'claude');
  assert.deepEqual(project.agents.map((a) => [a.provider, a.total]), [['claude', 900_000], ['codex', 100_000]]);
});

test('cache tokens follow includeCache while the cache fields stay reported', () => {
  const records = [rec(ago(0), { cwd: '/work/app', input: 10, output: 5, cacheRead: 100, cacheWrite: 20 })];
  const withCache = build(records);
  const without = build(records, { includeCache: false });
  assert.equal(withCache.totals.total, 135);
  assert.equal(without.totals.total, 15);
  assert.equal(without.totals.cacheRead, 100);
  assert.equal(without.totals.cacheWrite, 20);
});

test('provider, host and model filters narrow both attributed and unattributed usage', () => {
  const records = [
    rec(ago(0), { cwd: '/work/app', provider: 'claude' }),
    rec(ago(0), { cwd: '/work/app-wt', provider: 'codex', model: 'gpt-5-codex', sessionId: 's2' }),
    rec(ago(0), { cwd: '/elsewhere', provider: 'codex', model: 'gpt-5-codex', sessionId: 's3' }),
    rec(ago(0), { cwd: '/work/site', host: 'box', provider: 'claude', sessionId: 's4' }),
  ];
  const claude = build(records, { providers: ['claude'] });
  assert.equal(claude.totals.turns, 2);
  assert.equal(claude.projects.find((p) => p.name === 'app').turns, 1);
  const local = build(records, { hosts: ['local'] });
  assert.equal(local.totals.turns, 3);
  const selected = build(records, { models: ['gpt-5-codex'] });
  assert.equal(selected.totals.turns, 2);
  assert.equal(selected.unattributed.totals.turns, 1);
});

test('unattributed usage is grouped by working directory and capped with a remainder count', () => {
  const records = Array.from({ length: 22 }, (_, i) => rec(ago(0), { cwd: `/random/${i}`, project: 'scratch', sessionId: `s${i}` }));
  const r = build(records, { workspaces: [] });
  assert.equal(r.projects.length, 0);
  assert.equal(r.unattributed.projects.length, 20);
  assert.deepEqual(r.unattributed.projects.slice(0, 2).map((p) => p.name).sort(), ['/random/0', '/random/1']);
  assert.equal(r.unattributed.more, 2);
  assert.equal(r.unattributed.totals.turns, 22);
  assert.equal(r.attributed.turns, 0);
});

test('folder workspaces with the same name but different paths stay separate projects', () => {
  const first = { id: 'f1', name: 'app', kind: 'folder', path: '/work/one/app', branch: null, project: 'app', projectId: null, hostId: null };
  const second = { id: 'f2', name: 'app', kind: 'folder', path: '/work/two/app', branch: null, project: 'app', projectId: null, hostId: null };
  const r = build([
    rec(ago(0), { cwd: '/work/one/app', sessionId: 'a' }),
    rec(ago(0), { cwd: '/work/two/app', sessionId: 'b' }),
  ], { workspaces: [first, second] });
  assert.equal(r.projectCount, 2);
  assert.deepEqual(r.projects.map((project) => project.workspaces[0].path).sort(), ['/work/one/app', '/work/two/app']);
});

test('unattributed directories merge separator and case spellings and keep the first readable path', () => {
  const r = buildWorkspaceReport([
    rec(ago(0), { cwd: 'C:\\Repo\\Sub', project: 'Sub', sessionId: 'a' }),
    rec(ago(0), { cwd: 'C:/repo/sub/', project: 'Sub', sessionId: 'b' }),
  ], { now: NOW, range: '7d', workspaces: [], caseInsensitive: true });
  assert.equal(r.unattributed.projects.length, 1);
  assert.equal(r.unattributed.projects[0].name, 'C:/Repo/Sub');
  assert.equal(r.unattributed.projects[0].turns, 2);
});

test('the report is strict JSON: no undefined, NaN or Infinity values', () => {  const r = build([
    rec(ago(0), { cwd: '/work/app' }),
    rec(ago(0), { cwd: '/elsewhere', project: 'scratch', sessionId: 's2' }),
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('outside the range and future records stay out of every bucket', () => {
  const r = build([
    rec(ago(30), { cwd: '/work/app' }),
    rec(ago(8), { cwd: '/work/app' }),
    rec(ago(-1), { cwd: '/work/app' }),
    rec(ago(0), { cwd: '/work/app' }),
  ]);
  assert.equal(r.totals.turns, 1);
  assert.equal(r.projects[0].turns, 1);
});
