import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import activate, { compact, deactivate, startWorker } from '../src/worker.mjs';
import { buildReport } from '../src/core/report.mjs';
import { asTable } from '../src/core/table.mjs';
import { sessionKey } from '../src/core/sessions.mjs';
import { DEFAULT_CATALOG, estimateCostUsd } from '../src/core/pricing.mjs';
import { buildCatalog } from '../src/core/catalog.mjs';
import { cacheDir } from '../src/node/paths.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const NOON = () => new Date(2026, 10, 3, 12, 0, 0); // local noon, 2026-11-03
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Records are built from local parts so they land on today in any TZ.
const usageRecord = (over = {}) => ({
  provider: 'claude',
  ts: new Date(2026, 10, 3, 9, 0, 0).toISOString(),
  model: 'claude-sonnet-4-5',
  project: 'pyrosome',
  sessionId: 's1',
  input: 100,
  output: 50,
  cacheRead: 0,
  cacheWrite: 0,
  cwd: '',
  host: 'local',
  ...over,
});

const result = (records, changed = false, extra = {}) => ({ records, files: 1, errors: 0, changed, ...extra });

// Orca host stand-in. settings.get answers from mock.settings; workspace.list from workspaces().
function mockOrca({ settings = {}, workspaces = () => ({ workspaces: [] }), agents = [], focus = null } = {}) {
  const mock = { handlers: new Map(), posts: [], hostCalls: [], logs: [], settings, failSettings: false };
  mock.orca = {
    panels: {
      handle: (name, fn) => mock.handlers.set(name, fn),
      post: (name, payload) => mock.posts.push([name, payload]),
    },
    host: {
      call: async (method, args) => {
        mock.hostCalls.push([method, args]);
        if (method === 'settings.get') {
          if (mock.failSettings) throw new Error('settings offline');
          return { settings: mock.settings };
        }
        if (method === 'settings.set') {
          mock.settings = { ...mock.settings, [args.key]: args.value };
          return { ok: true };
        }
        if (method === 'workspace.list') return workspaces();
        if (method === 'workspace.readContext') return focus;
        if (method === 'agents.list') return { agents };
      },
    },
    log: (message) => mock.logs.push(message),
    events: {
      on: (name, fn) => {
        (mock.listeners[name] ||= []).push(fn);
        return { dispose: () => (mock.disposed = (mock.disposed || 0) + 1) };
      },
    },
  };
  mock.listeners = {};
  mock.emit = (name, payload) => (mock.listeners[name] || []).forEach((fn) => fn(payload));
  mock.statusUpdates = () => mock.hostCalls.filter(([method]) => method === 'statusBar.update').map(([, args]) => args);
  mock.callsTo = (name) => mock.hostCalls.filter(([method]) => method === name);
  mock.changedPosts = () => mock.posts.filter(([name]) => name === 'usage.changed').length;
  return mock;
}

test('session picker uses source rows before global deduplication and labels exact open sessions', async (t) => {
  const id = '0197ba02-448a-7d25-b393-12f2536dcc6a';
  const restored = usageRecord({
    provider: 'codex', model: 'gpt-6-sol', project: 'insights', cwd: '/work/insights',
    sessionId: `rollout-2026-10-02T08-30-10-${id}`, ts: '2026-10-02T08:30:10Z', key: 'copied-turn',
    input: 40, output: 10, cacheRead: 50, cacheWrite: 25,
  });
  const original = { ...restored, sessionId: 'original' };
  const mock = mockOrca({
    agents: [{ sessionId: id, agent: 'codex', title: 'Session picker' }],
    focus: { workspaceId: 'w-insights', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({ workspaces: [
      { id: 'w-insights', kind: 'worktree', name: 'main', project: 'insights', projectId: 'p-insights', path: '/work/insights', branch: 'main', hostId: 'local', hostLabel: null },
    ] }),
  });
  const scanner = fakeScanner(() => result([original], false, {
    sources: [
      { id: 'original', table: asTable([original]) },
      { id: 'restored', table: asTable([restored, { ...restored }]) },
      { id: 'remote', table: asTable([{ ...restored, host: 'ssh:devbox', input: 70 }]) },
    ],
  }));
  const worker = startWorker(mock.orca, scanner, { now: NOON });
  t.after(() => worker.stop());
  await worker.ready;
  const sessions = mock.handlers.get('usage.sessions');
  const selected = sessionKey('codex', 'local', id);
  const initial = await sessions({ query: 'picker insights', selected });
  assert.deepEqual(initial.choices.map(({ key, open, title }) => ({ key, open, title })), [{ key: selected, open: true, title: 'Session picker' }]);
  assert.equal(initial.selected.total, 100, 'a copied turn counts once, excluding cache writes from tokens');
  assert.equal(initial.selected.cacheRead, 50);
  assert.equal(initial.selected.costUsd, estimateCostUsd(restored));
  assert.equal(initial.selected.records, 1);
  assert.deepEqual(initial.selected.byModel.map(({ model, total }) => [model, total]), [['gpt-6-sol', 100]]);
  assert.equal(initial.selected.activity.buckets[0].total, 100);
  assert.equal((await sessions({ selected: sessionKey('codex', 'ssh:devbox', id) })).selected.total, 130);
  assert.equal((await sessions({ selected: 'missing' })).selected, null);
  assert.equal(scanner.calls.scan, 1, 'typing or choosing does not start another disk scan');
  await assert.rejects(sessions({ offset: -1 }), { code: 'invalid_params' });
});

test('restoring a session shares the startup scan, and a forced refresh reads new turns without a global report', async (t) => {
  const mock = mockOrca();
  const { build, options } = recordingBuild();
  const scanner = fakeScanner((n) => result(Array.from({ length: n }, () => usageRecord())));
  const worker = startWorker(mock.orca, scanner, { now: NOON, build });
  t.after(() => worker.stop());
  const sessions = mock.handlers.get('usage.sessions');
  const selected = sessionKey('claude', 'local', 's1');
  const [restored] = await Promise.all([sessions({ selected }), worker.ready]);
  assert.equal(restored.selected.total, 150);
  assert.equal(mock.statusUpdates()[0].text, '150 today');
  assert.equal((await sessions({ selected, refresh: true })).selected.total, 300);
  assert.equal((await sessions({ selected })).selected.total, 300);
  assert.deepEqual(scanner.calls.order, ['scan', 'scan:force']);
  assert.equal(options.length, 0);
  await assert.rejects(sessions({ selected, refresh: 'true' }), { code: 'invalid_params' });
});

test('a price change reprices cached sessions, reports and the status bar with unchanged records', async (t) => {
  const mock = mockOrca();
  const current = result([usageRecord({ input: 1_000_000, output: 0 })]);
  const selected = sessionKey('claude', 'local', 's1');
  let catalog = buildCatalog([], null, { v: 1, models: {
    'claude-sonnet-4-5': { provider: 'anthropic', input: 8, output: 15, cacheRead: 1, cacheWrite: { default: 10 } },
  } });
  const priceBook = {
    catalog: async () => catalog,
    reset: async () => { catalog = DEFAULT_CATALOG; return { ok: true, version: catalog.version }; },
  };
  const worker = startWorker(mock.orca, fakeScanner(() => current), { now: NOON, priceBook });
  t.after(() => worker.stop());
  await worker.ready;
  const sessions = mock.handlers.get('usage.sessions');
  const report = mock.handlers.get('usage.report');
  assert.equal((await sessions({ selected })).selected.costUsd, 8);
  assert.equal((await report({})).totals.costUsd, 8);
  assert.match(mock.statusUpdates().at(-1).tooltip, /\$8\.00 est\./);
  await mock.handlers.get('prices.reset')();
  assert.deepEqual(mock.posts, [['usage.changed', { generatedAt: NOON().toISOString(), pricesChanged: true }]]);
  assert.equal((await sessions({ selected })).selected.costUsd, 3);
  assert.equal((await report({})).totals.costUsd, 3);
  assert.match(mock.statusUpdates().at(-1).tooltip, /\$3\.00 est\./);
});

// Stands in for createScanner. `scan(n)` gets the 1-based call number and returns a scan result.
function fakeScanner(scan = () => result([])) {
  const calls = { scan: 0, reset: 0, flush: 0, roots: [], order: [] };
  return {
    calls,
    async scan(opts) {
      calls.scan++;
      calls.order.push(opts?.force ? 'scan:force' : 'scan');
      return scan(calls.scan);
    },
    setExtraRoots(roots) {
      calls.roots.push(roots);
    },
    reset() {
      calls.reset++;
      calls.order.push('reset');
    },
    async flush() {
      calls.flush++;
      calls.order.push('flush');
    },
  };
}

// Stands in for createSshSource. Each host keeps its scans (forced flags), closes and cache file.
// hold(host, gate) makes the host's next run wait for gate. setRecords(host, list) sets what its
// runs return. Like the real source, a scan without force returns the last result.
function fakeSsh({ onClose = () => {} } = {}) {
  const info = new Map();
  const gates = new Map();
  const records = new Map();
  const titles = new Map();
  const details = new Map();
  const resolvedTitles = new Map();
  const entry = (host) => {
    if (!info.has(host)) info.set(host, { scans: [], closes: 0, state: 'loading', last: null, cacheFile: undefined });
    return info.get(host);
  };
  const make = ({ host, name, cacheFile, port }) => {
    if (name !== undefined) entry(host).name = name;
    const rec = entry(host);
    rec.cacheFile = cacheFile;
    rec.port = port;
    const status = () => ({
      id: `ssh:${host}`,
      kind: 'ssh',
      label: host,
      state: rec.state,
      files: 1,
      records: rec.last ? rec.last.records.length : 0,
      lastScanAt: null,
      ms: 0,
    });
    return {
      id: `ssh:${host}`,
      kind: 'ssh',
      label: host,
      scan({ force = false } = {}) {
        rec.scans.push(force);
        if (!force && rec.last) return Promise.resolve(rec.last);
        const gate = gates.get(host);
        gates.delete(host);
        const finish = () => {
          rec.state = 'ok';
          rec.last = { records: (records.get(host) ?? []).slice(), status: status(), changed: true, titles: new Map(titles.get(host) ?? []) };
          return rec.last;
        };
        return gate ? gate.then(finish) : Promise.resolve(finish());
      },
      detail({ provider, id, paths } = {}) {
        rec.details = (rec.details ?? 0) + 1;
        rec.detailPaths = paths;
        const value = details.get(`${host}:${provider}:${id}`);
        return Promise.resolve(typeof value === 'function' ? value({ provider, id, paths }) : value ?? null);
      },
      resolveTitles({ sessions = [] } = {}) {
        rec.resolveTitleCalls = (rec.resolveTitleCalls ?? 0) + 1;
        const out = new Map();
        for (const session of sessions) {
          const title = resolvedTitles.get(`${host}:${session.provider}:${session.id}`);
          if (title) out.set(session.key, title);
        }
        return Promise.resolve(out);
      },
      status,
      flush: async () => {},
      close: async () => {
        rec.closes++;
        onClose(host);
      },
    };
  };
  return {
    make,
    info,
    hold: (host, gate) => gates.set(host, gate),
    setRecords: (host, list) => records.set(host, list),
    setTitles: (host, list) => titles.set(host, list),
    setDetail: (host, provider, id, value) => details.set(`${host}:${provider}:${id}`, value),
    setResolvedTitle: (host, provider, id, title) => resolvedTitles.set(`${host}:${provider}:${id}`, title),
  };
}

// Wraps the real buildReport and remembers the options of every build.
function recordingBuild() {
  const options = [];
  const build = (records, opts) => {
    options.push(opts);
    return buildReport(records, opts);
  };
  return { build, options };
}

async function waitFor(check, ms = 2000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('timed out waiting for condition');
    await sleep(2);
  }
}

test('manifest is the trusted worker with exactly the declared keys', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'orca-plugin.json'), 'utf8'));
  const allowedTop = ['manifestVersion', 'id', 'name', 'version', 'execution', 'description', 'author', 'license', 'repository', 'icon', 'cover', 'screenshots', 'engines', 'pluginApi', 'main', 'contributes', 'capabilities']
  assert.deepEqual(Object.keys(manifest).filter((k) => !allowedTop.includes(k)), [], 'no unknown top-level keys')
  assert.equal(manifest.manifestVersion, 2)
  assert.equal(manifest.id, 'usage-meter')
  assert.equal(manifest.name, 'Usage Meter')
  assert.deepEqual(manifest.author, { name: 'WangDF-X', url: 'https://github.com/WangDF-X' })
  assert.equal(manifest.repository, 'https://github.com/WangDF-X/orca-usage-meter')
  assert.equal(manifest.publisher, undefined, 'publisher is derived from the repo owner')
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.main, 'src/worker.mjs')
  assert.equal(manifest.pluginApi, 1)
  assert.deepEqual(manifest.engines, { orca: '>=1.4.248' })
  assert.deepEqual(Object.keys(manifest.contributes).sort(), ['commands', 'events', 'panels', 'settings', 'statusBarItems'])
  assert.deepEqual(manifest.contributes.statusBarItems, [{ id: 'today', text: '—', icon: 'bar-chart-3', tooltip: 'Usage Meter', command: 'toggleSidebar' }])
  assert.deepEqual(manifest.contributes.commands, [{ id: 'toggleSidebar', title: 'Usage Meter: Show or hide the right sidebar', action: 'sidebar.right.toggle' }])
  assert.deepEqual(manifest.contributes.events, [{ on: 'agent.status.changed' }, { on: 'workspace.changed' }])
  assert.deepEqual(manifest.contributes.panels, [{ id: 'insights', title: 'Usage Meter', icon: 'bar-chart-3', entry: 'panel/index.html' }])
  assert.deepEqual(manifest.capabilities, [{ kind: 'workspace:read' }, { kind: 'settings:own' }, { kind: 'agent:read' }])
  assert.ok(existsSync(path.join(root, manifest.main)), 'main exists')
  assert.ok(existsSync(path.join(root, manifest.contributes.panels[0].entry)), 'panel entry exists')
})

test('manifest declares the source settings as multiline strings', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'orca-plugin.json'), 'utf8'))
  assert.deepEqual(manifest.contributes.settings.map((s) => s.key), ['extraClaudeFolders', 'extraCodexFolders', 'sshHosts', 'disabledFolders', 'defaultRange'])
  for (const setting of manifest.contributes.settings.slice(0, 4)) {
    assert.deepEqual(Object.keys(setting), ['key', 'title', 'description', 'type', 'multiline', 'default', 'placeholder'])
    assert.equal(setting.type, 'string')
    assert.equal(setting.multiline, true)
    assert.equal(setting.default, '')
    assert.ok(setting.description.length > 0 && setting.placeholder.length > 0)
  }
  assert.equal(manifest.contributes.settings[0].title, '额外 Claude Code 文件夹 | Extra Claude Code folders')
  assert.equal(manifest.contributes.settings[1].title, '额外 Codex 文件夹 | Extra Codex folders')
  assert.equal(manifest.contributes.settings[2].title, 'SSH 主机 | SSH hosts')
  assert.match(manifest.contributes.settings[2].description, /Linux or macOS/)
  assert.match(manifest.contributes.settings[2].description, /仅支持密钥或 ssh-agent 登录/)
  assert.equal(manifest.contributes.settings[3].title, '已停用的记录文件夹 | Turned-off transcript folders')
  for (const setting of manifest.contributes.settings) {
    assert.match(setting.title, /[A-Za-z]/, `${setting.key} title keeps English`)
    assert.match(setting.title, /[一-鿿]/, `${setting.key} title includes Chinese`)
    assert.match(setting.description, /[A-Za-z]/, `${setting.key} description keeps English`)
    assert.match(setting.description, /[一-鿿]/, `${setting.key} description includes Chinese`)
  }
})

test('manifest declares the Default range setting as a picker of the panel ranges', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'orca-plugin.json'), 'utf8'))
  const setting = manifest.contributes.settings.find((s) => s.key === 'defaultRange')
  assert.equal(setting.title, '默认时间范围 | Default range')
  assert.match(setting.description, /面板打开时使用的时间范围/)
  assert.equal(setting.type, 'string')
  assert.equal(setting.default, '7d')
  assert.deepEqual(setting.enum, ['1d', '7d', '30d', '90d', 'all'])
  assert.deepEqual(setting.enumLabels, ['今天 | Today', '7天 | 7d', '30天 | 30d', '90天 | 90d', '全部 | All'])
  const html = readFileSync(path.join(root, 'src/panel/panel.html'), 'utf8')
  for (const range of setting.enum) assert.match(html, new RegExp(`data-range="${range}"`))
})

test('startWorker registers the usage, session, and price handlers', async () => {
  const mock = mockOrca();
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  assert.deepEqual([...mock.handlers.keys()].sort(), [
    'prices.apply',
    'prices.reset',
    'prices.status',
    'prices.sync',
    'prices.undo',
    'sources.toggle',
    'usage.projects',
    'usage.refresh',
    'usage.report',
    'usage.sessions',
  ]);
  await worker.stop();
});

test('usage.report defaults to 7d and filters by provider', async () => {
  const mock = mockOrca();
  const records = [usageRecord(), usageRecord({ provider: 'codex', model: 'gpt-5-codex', sessionId: 'c1', output: 10 })];
  const worker = startWorker(mock.orca, fakeScanner(() => result(records)), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');

  const all = await handler({});
  assert.equal(all.range, '7d');
  assert.equal(all.totals.turns, 2);

  const codex = await handler({ range: '30d', providers: ['codex'] });
  assert.equal(codex.range, '30d');
  assert.equal(codex.totals.turns, 1);
  assert.deepEqual(codex.byProvider.map((p) => p.provider), ['codex']);
  await worker.stop();
});

test('usage.report rejects bad input with code invalid_params', async () => {
  const mock = mockOrca();
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  const bad = [
    { range: '1y' }, { range: null }, { range: 7 }, { providers: 'claude' }, { providers: ['claude', 3] }, { providers: null },
    { scope: 'folders' }, { scope: null }, { scope: ['worktrees'] },
    { hosts: 'local' }, { hosts: ['local', 3] }, { hosts: [''] }, { hosts: null },
    null, '7d', ['7d'],
  ];
  for (const input of bad) {
    await assert.rejects(handler(input), (error) => error.code === 'invalid_params', JSON.stringify(input));
    await assert.rejects(mock.handlers.get('usage.refresh')(input), (error) => error.code === 'invalid_params', JSON.stringify(input));
  }
  await worker.stop();
});

test('usage.report reuses its Report while the scan records are unchanged', async () => {
  const mock = mockOrca();
  const { build, options } = recordingBuild();
  let current = result([usageRecord()]);
  const worker = startWorker(mock.orca, fakeScanner(() => current), { now: NOON, pollMs: 60_000, build });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');

  await handler({ range: '30d' });
  const built = options.length;
  await handler({ range: '30d' });
  assert.equal(options.length, built, 'same records and request: no new build');

  current = result([usageRecord(), usageRecord({ sessionId: 's2' })]);
  const c = await handler({ range: '30d' });
  assert.equal(options.length, built + 1);
  assert.equal(c.totals.turns, 2);
  await worker.stop();
});

test('Today reports and refreshes expire at local midnight without new records', async () => {
  const mock = mockOrca();
  let at = new Date(2026, 10, 3, 23, 59, 59);
  const current = result([usageRecord()]);
  const { build, options } = recordingBuild();
  const worker = startWorker(mock.orca, fakeScanner(() => current), { now: () => at, pollMs: 60_000, build });
  try {
    await worker.ready;
    const handler = mock.handlers.get('usage.report');
    const today = await handler({ range: '1d' });
    assert.equal(today.range, '1d');
    assert.equal(today.totals.total, 150);
    const built = options.length;
    await mock.handlers.get('usage.refresh')({ range: '1d' });
    assert.equal(options.length, built, 'same local day and records reuse the report');
    at = new Date(2026, 10, 4, 0, 0, 0);
    const tomorrow = await handler({ range: '1d' });
    assert.equal(options.length, built + 1);
    assert.equal(tomorrow.totals.total, 0);
    assert.equal(tomorrow.today.total, 0);
    assert.equal(tomorrow.daily[0].day, '2026-11-04');
  } finally {
    await worker.stop();
  }
});

test('poll notifies the panel when the local day changes without new usage', async () => {
  const mock = mockOrca();
  let at = new Date(2026, 10, 3, 23, 59, 59);
  const current = result([usageRecord()]);
  const worker = startWorker(mock.orca, fakeScanner(() => current), { now: () => at, pollMs: 2 });
  try {
    await worker.ready;
    const before = mock.changedPosts();
    at = new Date(2026, 10, 4, 0, 0, 0);
    for (let i = 0; i < 100 && mock.changedPosts() === before; i++) await sleep(2);
    assert.equal(mock.changedPosts(), before + 1);
    await sleep(10);
    assert.equal(mock.changedPosts(), before + 1, 'only notify once for the new day');
  } finally {
    await worker.stop();
  }
});

test('usage.refresh forces a rescan without dropping the file cache, for the requested range', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const before = scanner.calls.order.length;
  const report = await mock.handlers.get('usage.refresh')({});
  assert.deepEqual(scanner.calls.order.slice(before), ['scan:force']);
  assert.equal(scanner.calls.reset, 0);
  assert.equal(report.range, '7d');
  const r30 = await mock.handlers.get('usage.refresh')({ range: '30d' });
  assert.equal(r30.range, '30d');
  await assert.rejects(() => mock.handlers.get('usage.refresh')({ range: 'nope' }), { code: 'invalid_params' });
  assert.equal(report.totals.turns, 1);
  await worker.stop();
});

test('status bar shows today tokens and estimated cost on start', async () => {
  const mock = mockOrca();
  const records = [usageRecord({ input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })];
  const worker = startWorker(mock.orca, fakeScanner(() => result(records)), { statusBar: true, now: NOON, pollMs: 60_000 });
  await worker.ready;
  const [update] = mock.statusUpdates();
  assert.equal(update.id, 'today');
  assert.equal(update.text, '1M today');
  assert.match(update.tooltip, /^Today: 1M tokens · \$3\.00 est\./);
  await worker.stop();
});

test('status bar shows $0.00 when today has only unpriced usage', async () => {
  const mock = mockOrca();
  const records = [usageRecord({ provider: 'codex', model: 'gpt-5-codex', output: 1200, input: 0 })];
  const worker = startWorker(mock.orca, fakeScanner(() => result(records)), { statusBar: true, now: NOON, pollMs: 60_000 });
  await worker.ready;
  const [update] = mock.statusUpdates();
  assert.equal(update.text, '1.2k today');
  assert.match(update.tooltip, /^Today: 1\.2k tokens · \$0\.00 est\./);
  await worker.stop();
});

test('background poll posts usage.changed only for a scan that changed data', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner((n) => result([usageRecord()], n === 1));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 2 });
  await waitFor(() => scanner.calls.scan >= 3);
  await worker.stop();
  assert.deepEqual(mock.posts, [['usage.changed', { generatedAt: NOON().toISOString() }]]);
});

test('background poll never overlaps a running scan', async () => {
  const mock = mockOrca();
  let running = 0;
  let peak = 0;
  const scanner = fakeScanner(async () => {
    running++;
    peak = Math.max(peak, running);
    await sleep(15);
    running--;
    return result([]);
  });
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 1 });
  await waitFor(() => scanner.calls.scan >= 4);
  await worker.stop();
  assert.equal(peak, 1);
});

test('a failed scan is logged and the poll keeps running', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner((n) => {
    if (n === 1) throw new Error('disk gone');
    return result([usageRecord()]);
  });
  const worker = startWorker(mock.orca, scanner, { statusBar: true, now: NOON, pollMs: 2 });
  await waitFor(() => mock.statusUpdates().length >= 1);
  await worker.stop();
  assert.match(mock.logs[0], /disk gone/);
});

test('a rejected statusBar.update is logged and the poll keeps running', async () => {
  const mock = mockOrca();
  mock.orca.host.call = async () => {
    throw new Error('host down');
  };
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 2 });
  await waitFor(() => scanner.calls.scan >= 3);
  await worker.stop();
  assert.ok(mock.logs.some((line) => /host down/.test(line)));
});

test('stop clears the timer, flushes the scanner, and ends scanning', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner(() => result([]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 2 });
  await worker.ready;
  await worker.stop();
  const scans = scanner.calls.scan;
  await sleep(20);
  assert.equal(scanner.calls.scan, scans);
  assert.equal(scanner.calls.flush, 1);
  assert.equal(scanner.calls.order.at(-1), 'flush');
});

test('compact formats token counts', () => {
  assert.equal(compact(0), '0');
  assert.equal(compact(999), '999');
  assert.equal(compact(1200), '1.2k');
  assert.equal(compact(3_000_000), '3M');
  assert.equal(compact(3_400_000), '3.4M');
  assert.equal(compact(15_900_000_000), '15.9B');
});

test('deactivate without activate is a no-op', async () => {
  await deactivate();
});

test('settings folders are trimmed, ~ expands, comments and blanks drop, relative paths are skipped once', async () => {
  const home = path.join(os.tmpdir(), 'usage-home');
  const abs = path.join(os.tmpdir(), 'abs-claude');
  const mock = mockOrca({
    settings: {
      extraClaudeFolders: `  ~/backup/.claude \n# archived\n\n${abs}\r\nrelative/dir\n~/backup/.claude`,
      extraCodexFolders: '~\n',
      sshHosts: '',
    },
  });
  const scanner = fakeScanner(() => result([]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, home, platform: process.platform });
  await worker.ready;
  await mock.handlers.get('usage.report')({});
  await mock.handlers.get('usage.report')({});
  const last = scanner.calls.roots.at(-1);
  assert.deepEqual(last, { claude: [path.join(home, 'backup', '.claude'), abs], codex: [home], disabled: [] });
  assert.equal(mock.logs.filter((line) => /relative\/dir/.test(line)).length, 1, 'logged once across scans');
  await worker.stop();
});

test('SSH hosts are trimmed and de-duplicated, and each gets a cache file under the cache dir', async () => {
  const dir = path.join(os.tmpdir(), 'usage-ssh-cache');
  const mock = mockOrca({ settings: { sshHosts: '# old box\n box \n\nuser@example.com\nbox' } });
  const ssh = fakeSsh();
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, sshCacheDir: dir, makeSshSource: ssh.make });
  await worker.ready;
  assert.deepEqual([...ssh.info.keys()].sort(), ['box', 'user@example.com']);
  assert.match(ssh.info.get('box').cacheFile, /ssh-v3-box-[0-9a-f]{10}\.json$/);
  assert.match(ssh.info.get('user@example.com').cacheFile, /ssh-v3-user_example\.com-[0-9a-f]{10}\.json$/);
  assert.equal(path.dirname(ssh.info.get('box').cacheFile), dir);
  assert.notEqual(ssh.info.get('user@example.com').cacheFile.replace('user@', 'user_'), ssh.info.get('box').cacheFile);
  await worker.stop();
});

test('remote workspaces do not add SSH hosts unless the user configured sshHosts', async () => {
  const remote = '/home/lusong/program/PddAvatar/webavatar';
  const mock = mockOrca({
    focus: { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({
      workspaces: [
        { id: 'w-remote', kind: 'worktree', name: 'main', path: remote, branch: 'main', project: 'webavatar', projectId: 'p-remote', hostId: 'ssh:ssh-h20' },
      ],
      truncated: false,
    }),
  });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({ host: 'ssh:H20', cwd: `${remote}/src`, sessionId: 'remote', input: 700 })]);
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
  });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({});
  assert.deepEqual(report.hosts, ['local']);
  assert.equal(ssh.info.size, 0, 'no SSH source is created without an explicit sshHosts entry');
  assert.equal(report.totals.turns, 1);
  await worker.stop();
});

test('session picker lists only sessions in the focused local workspace', async (t) => {
  const focus = { workspaceId: 'w-alpha', branch: 'main', displayName: 'main', terminals: [] };
  const rows = [
    { id: 'w-alpha', kind: 'worktree', name: 'main', project: 'alpha', projectId: 'p-alpha', path: '/work/alpha', branch: 'main', hostId: 'local', hostLabel: null },
    { id: 'w-beta', kind: 'worktree', name: 'feat', project: 'beta', projectId: 'p-beta', path: '/work/beta', branch: 'feat', hostId: 'local', hostLabel: null },
  ];
  const mock = mockOrca({
    agents: [{ sessionId: 's1', agent: 'claude', title: 'Open session' }],
    focus,
    workspaces: () => ({ workspaces: rows, truncated: false }),
  });
  const scanner = fakeScanner(() => result([
    usageRecord({ provider: 'claude', project: 'alpha', sessionId: 's1', cwd: '/work/alpha/sub', input: 100 }),
    usageRecord({ provider: 'claude', project: 'alpha', sessionId: 's2', cwd: '/work/alpha', input: 200, ts: '2026-10-02T09:00:00Z' }),
    usageRecord({ provider: 'claude', project: 'alpha', sessionId: 's5', cwd: '/work/alphabeta', input: 500 }),
    usageRecord({ provider: 'codex', project: 'beta', sessionId: 's3', cwd: '/work/beta', input: 300 }),
    usageRecord({ provider: 'opencode', project: 'alpha', sessionId: 's4', cwd: '/work/alpha', input: 400, host: 'ssh:H20' }),
  ]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  t.after(() => worker.stop());
  await worker.ready;
  const sessions = mock.handlers.get('usage.sessions');
  const root = await sessions({ query: '' });
  assert.deepEqual(root.workspace, { name: 'main', project: 'alpha', hostLabel: null, remote: false, remoteAuthorized: false });
  assert.equal(root.machines, undefined);
  assert.deepEqual(root.choices.map(({ id, title, open, host }) => ({ id, title, open, host })), [
    { id: 's1', title: 'Open session', open: true, host: 'local' },
    { id: 's2', title: '', open: false, host: 'local' },
  ]);
  const found = await sessions({ query: 's2', offset: 0 });
  assert.deepEqual(found.choices.map(({ id }) => id), ['s2']);
  assert.deepEqual(found.workspace, root.workspace);
  const other = await sessions({ query: 's3', offset: 0 });
  assert.deepEqual(other.choices, []);
  focus.workspaceId = 'w-beta';
  focus.branch = 'feat';
  focus.displayName = 'feat';
  const beta = await sessions({ query: '' });
  assert.deepEqual(beta.workspace, { name: 'feat', project: 'beta', hostLabel: null, remote: false, remoteAuthorized: false });
  assert.deepEqual(beta.choices.map(({ id }) => id), ['s3']);
});

test('session picker reports a missing workspace and never falls back to local records for a remote workspace', async (t) => {
  const remoteFocus = { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] };
  const remoteRows = [
    { id: 'w-remote', kind: 'worktree', name: 'main', project: 'webavatar', projectId: 'p-remote', path: '/home/me/webavatar', branch: 'main', hostId: 'ssh:ssh-h20', hostLabel: 'H20' },
  ];
  const remoteMock = mockOrca({ focus: remoteFocus, workspaces: () => ({ workspaces: remoteRows }) });
  const remoteWorker = startWorker(remoteMock.orca, fakeScanner(() => result([usageRecord({ cwd: '/home/me/webavatar' })])), { now: NOON, pollMs: 60_000 });
  t.after(() => remoteWorker.stop());
  await remoteWorker.ready;
  const remote = await remoteMock.handlers.get('usage.sessions')({ query: '' });
  assert.deepEqual(remote.workspace, { name: 'main', project: 'webavatar', hostLabel: 'H20', remote: true, remoteAuthorized: false });
  assert.deepEqual(remote.choices, [], 'a remote workspace does not read local records with the same path');

  const missingMock = mockOrca({ focus: { workspaceId: 'missing', branch: 'main', displayName: 'main', terminals: [] } });
  const missingWorker = startWorker(missingMock.orca, fakeScanner(() => result([usageRecord({ cwd: '/work/app' })])), { now: NOON, pollMs: 60_000 });
  t.after(() => missingWorker.stop());
  await missingWorker.ready;
  assert.deepEqual(await missingMock.handlers.get('usage.sessions')({ query: '' }), {
    selected: null, workspace: null, choices: [], previousOffset: null, nextOffset: null,
  });
});

test('workspace session matching folds local Windows paths and keeps remote POSIX paths case-sensitive', async (t) => {
  const localFocus = { workspaceId: 'w-win', branch: 'main', displayName: 'main', terminals: [] };
  const localRows = [
    { id: 'w-win', kind: 'worktree', name: 'main', project: 'App', projectId: 'p-app', path: 'C:\\Work\\App', branch: 'main', hostId: 'local', hostLabel: null },
  ];
  const localMock = mockOrca({ focus: localFocus, workspaces: () => ({ workspaces: localRows }) });
  const localWorker = startWorker(localMock.orca, fakeScanner(() => result([
    usageRecord({ sessionId: 'local-win', cwd: 'c:/work/app/sub' }),
    usageRecord({ sessionId: 'other', cwd: 'C:/Work/Other' }),
  ])), { now: NOON, pollMs: 60_000, platform: 'win32' });
  t.after(() => localWorker.stop());
  await localWorker.ready;
  assert.deepEqual((await localMock.handlers.get('usage.sessions')({ query: '' })).choices.map(({ id }) => id), ['local-win']);

  const remoteFocus = { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] };
  const remoteRows = [
    { id: 'w-remote', kind: 'worktree', name: 'main', project: 'App', projectId: 'p-remote', path: '/home/Me/App', branch: 'main', hostId: 'ssh:ssh-h20', hostLabel: 'H20' },
  ];
  const remoteMock = mockOrca({ settings: { sshHosts: 'H20' }, focus: remoteFocus, workspaces: () => ({ workspaces: remoteRows }) });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [
    usageRecord({ host: 'ssh:H20', cwd: '/home/me/app', sessionId: 'remote-lower' }),
    usageRecord({ host: 'ssh:H20', cwd: '/home/Me/App', sessionId: 'remote-exact' }),
  ]);
  const remoteWorker = startWorker(remoteMock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, platform: 'win32', makeSshSource: ssh.make });
  t.after(() => remoteWorker.stop());
  await remoteWorker.ready;
  const remote = await remoteMock.handlers.get('usage.sessions')({ query: '' });
  assert.equal(remote.workspace.remote, true);
  assert.equal(remote.workspace.remoteAuthorized, true);
  assert.deepEqual(remote.choices.map(({ id }) => id), ['remote-exact']);
});

test('remote Codex and OpenCode session titles from the SSH host appear in the picker and selected session', async (t) => {
  const id = '01a24a47-bae4-7a73-b3fc-7aa02c93ea42';
  const rawId = `rollout-2026-12-06T15-35-47-${id}`;
  const opencodeId = 'ses_remote';
  const mock = mockOrca({
    settings: { sshHosts: 'H20' },
    focus: { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({ workspaces: [
      { id: 'w-remote', kind: 'worktree', name: 'main', project: 'webavatar', projectId: 'p-remote', path: '/home/me/webavatar', branch: 'main', hostId: 'ssh:ssh-h20', hostLabel: 'H20' },
    ] }),
  });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [
    usageRecord({ provider: 'codex', model: 'gpt-6.2-sol', host: 'ssh:H20', cwd: '/home/me/webavatar', sessionId: rawId, input: 700 }),
    usageRecord({ provider: 'opencode', model: 'opencode/glm-5', host: 'ssh:H20', cwd: '/home/me/webavatar', sessionId: opencodeId, input: 300 }),
  ]);
  ssh.setTitles('H20', [
    [sessionKey('codex', 'ssh:H20', id), '集成 Codex 到 Orca'],
    [sessionKey('opencode', 'ssh:H20', opencodeId), '远程 OpenCode 会话'],
  ]);
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  t.after(() => worker.stop());
  await worker.ready;
  const sessions = mock.handlers.get('usage.sessions');
  const choices = await sessions({ query: 'Orca' });
  assert.equal(choices.choices.length, 1);
  assert.equal(choices.choices[0].title, '集成 Codex 到 Orca');
  const selected = await sessions({ selected: sessionKey('codex', 'ssh:H20', id) });
  assert.equal(selected.selected.title, '集成 Codex 到 Orca');
  const opencodeChoices = await sessions({ query: '远程 OpenCode' });
  assert.equal(opencodeChoices.choices.length, 1);
  assert.equal(opencodeChoices.choices[0].title, '远程 OpenCode 会话');
  assert.equal((await sessions({ selected: sessionKey('opencode', 'ssh:H20', opencodeId) })).selected.title, '远程 OpenCode 会话');
});

test('missing remote titles are resolved once for the picker and selected session', async (t) => {
  const id = '01a27aa5-1a63-7000-a31f-ced10b714f4b';
  const mock = mockOrca({
    settings: { sshHosts: 'H20' },
    focus: { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({ workspaces: [
      { id: 'w-remote', kind: 'worktree', name: 'main', project: 'webavatar', projectId: 'p-remote', path: '/home/me/webavatar', branch: 'main', hostId: 'ssh:ssh-h20', hostLabel: 'H20' },
    ] }),
  });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({ provider: 'codex', host: 'ssh:H20', cwd: '/home/me/webavatar', sessionId: `rollout-2026-12-16T00-59-30-${id}` })]);
  ssh.setResolvedTitle('H20', 'codex', id, 'Recovered remote title');
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  t.after(() => worker.stop());
  await worker.ready;
  const sessions = mock.handlers.get('usage.sessions');
  const selected = await sessions({ selected: sessionKey('codex', 'ssh:H20', id) });
  assert.equal(selected.selected.title, 'Recovered remote title');
  const found = await sessions({ query: 'Recovered', offset: 0 });
  assert.equal(found.choices[0]?.title, 'Recovered remote title');
  assert.equal(ssh.info.get('H20').resolveTitleCalls, 1, 'the resolved title is remembered by the worker');
});

test('a selected remote session reads its context and performance through the SSH detail path', async (t) => {
  const id = '01a25f96-13a8-7430-a3bf-08e9a3d34fb5';
  const rawId = `rollout-2026-12-06T15-35-47-${id}`;
  const started = Date.UTC(2026, 10, 21, 13);
  const stamp = (ms) => new Date(ms).toISOString();
  const mock = mockOrca({ settings: { sshHosts: 'H20' } });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({
    provider: 'codex', model: 'gpt-6-sol', host: 'ssh:H20', sessionId: rawId, input: 500, output: 100,
    key: JSON.stringify(['codex', 't', 't1', 'm', stamp(started), 'total', 'usage']),
  })]);
  ssh.setDetail('H20', 'codex', id, {
    provider: 'codex', id, version: 'v1',
    files: [{
      path: '/remote/rollout.jsonl',
      rows: [
        { type: 'session_meta', timestamp: stamp(started), payload: { id } },
        { type: 'turn_context', timestamp: stamp(started), payload: { model: 'gpt-6-sol', turn_id: 't1' } },
        { type: 'event_msg', timestamp: stamp(started), payload: { type: 'task_started', turn_id: 't1', model_context_window: 400_000 } },
        { type: 'response_item', timestamp: stamp(started + 100), payload: { type: 'message', role: 'user', contentChars: 10 } },
        { type: 'event_msg', timestamp: stamp(started + 1_000), payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 100 }, total_token_usage: { input_tokens: 500, output_tokens: 100 } } } },
        { type: 'event_msg', timestamp: stamp(started + 2_000), payload: { type: 'task_complete', turn_id: 't1', duration_ms: 5_000, time_to_first_token_ms: 800 } },
      ],
    }],
  });
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  t.after(() => worker.stop());
  await worker.ready;
  const selected = await mock.handlers.get('usage.sessions')({ selected: sessionKey('codex', 'ssh:H20', id) });
  assert.equal(selected.selected.context.latest.tokens, 500);
  assert.equal(selected.selected.context.latest.limit, 400_000);
  assert.equal(selected.selected.performance.sampleCount, 1);
  assert.equal(selected.selected.performance.duration.value, 5_000);
  assert.equal(selected.selected.performance.speed.samples, 1);
  assert.equal(ssh.info.get('H20').details, 1);
  assert.deepEqual(ssh.info.get('H20').detailPaths, ['']);
});

test('Projects uses Orca workspace.list rows, while explicit SSH hosts still feed Global usage', async () => {
  const remote = '/home/lusong/program/PddAvatar/webavatar';
  const mock = mockOrca({
    settings: { sshHosts: 'H20' },
    focus: { workspaceId: 'w-local', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({
      workspaces: [{ id: 'w-local', kind: 'worktree', name: 'main', path: '/local/app', branch: 'main', project: 'local', projectId: 'p-local', hostId: 'local' }],
      truncated: false,
    }),
  });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({ host: 'ssh:H20', cwd: `${remote}/src`, sessionId: 'r1', input: 700 })]);
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
  });
  await worker.ready;
  const projects = await mock.handlers.get('usage.projects')({});
  assert.equal(projects.focused.path, '/local/app');
  assert.equal(projects.projects.some((entry) => entry.id === 'p-remote'), false);
  assert.deepEqual(projects.projects.map((entry) => entry.id), ['p-local']);
  const report = await mock.handlers.get('usage.report')({});
  assert.deepEqual(report.hosts, ['local', 'ssh:H20']);
  assert.equal(report.byHost.find((entry) => entry.host === 'ssh:H20').total, 750);
  await worker.stop();
});

test('SSH sources follow the explicit sshHosts setting and close removed hosts', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'H20' } });
  const ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({ host: 'ssh:H20' })]);
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
  });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({});
  assert.deepEqual([...ssh.info.keys()], ['H20']);
  assert.equal(ssh.info.get('H20').name, 'H20');
  assert.deepEqual(report.hosts, ['local', 'ssh:H20']);

  mock.settings.sshHosts = '';
  const empty = await mock.handlers.get('usage.report')({});
  assert.equal(ssh.info.get('H20').closes, 1, 'the host removed from settings is closed');
  assert.deepEqual(empty.hosts, ['local']);
  await worker.stop();
});

test('"name = host" lines give an SSH host a display name; duplicate names keep the first', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'aws = ec2-1-2-3-4.example.com\naws = other.example.com\nplain' } });
  const ssh = fakeSsh();
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  assert.deepEqual([...ssh.info.keys()].sort(), ['ec2-1-2-3-4.example.com', 'plain']);
  assert.equal(ssh.info.get('ec2-1-2-3-4.example.com').name, 'aws');
  assert.equal(ssh.info.get('plain').name, 'plain');
  await worker.stop();
});

test('an SSH host the source refuses is skipped with one log line', async () => {
  const mock = mockOrca({ settings: { sshHosts: '-bad' } });
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  await mock.handlers.get('usage.report')({});
  await mock.handlers.get('usage.report')({});
  assert.equal(mock.logs.filter((line) => /SSH host "-bad" was skipped/.test(line)).length, 1);
  const report = await mock.handlers.get('usage.report')({});
  assert.deepEqual(report.sources.map((s) => s.id), ['local']);
  await worker.stop();
});

test('a failed settings read logs once, scans with no folders or hosts, and never fails the report', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'box' } });
  mock.failSettings = true;
  const ssh = fakeSsh();
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  const first = await mock.handlers.get('usage.report')({});
  await mock.handlers.get('usage.report')({});
  assert.equal(mock.logs.filter((line) => /could not read settings/.test(line)).length, 1);
  assert.deepEqual(scanner.calls.roots.at(-1), { claude: [], codex: [], disabled: [] });
  assert.equal(ssh.info.size, 0);
  assert.deepEqual(first.sources.map((s) => s.id), ['local']);
  mock.failSettings = false;
  await mock.handlers.get('usage.report')({});
  assert.equal(ssh.info.size, 1, 'hosts come back when settings do');
  await worker.stop();
});

test('an SSH host that finishes inside the wait is merged with status ok and no usage.changed', async () => {
  const mock = mockOrca();
  const ssh = fakeSsh();
  ssh.setRecords('box', [usageRecord({ host: 'ssh:box', sessionId: 'remote' })]);
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
  });
  await worker.ready;
  mock.settings.sshHosts = 'box';
  const report = await mock.handlers.get('usage.report')({});
  assert.equal(report.sources.find((s) => s.id === 'ssh:box').state, 'ok');
  assert.deepEqual(report.sources.find((s) => s.id === 'ssh:box').agents, ['claude']);
  assert.equal(report.totals.turns, 2);
  assert.equal(mock.changedPosts(), 0);
  await worker.stop();
});

test('an SSH host still running after the wait is reported loading, then usage.changed posts when it finishes', async () => {
  const mock = mockOrca();
  const ssh = fakeSsh();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
    sshWaitMs: 20,
  });
  await worker.ready;
  mock.settings.sshHosts = 'slow';
  let release;
  ssh.hold('slow', new Promise((resolve) => (release = resolve)));
  ssh.setRecords('slow', [usageRecord({ host: 'ssh:slow', sessionId: 'remote' })]);

  const started = Date.now();
  const handler = mock.handlers.get('usage.report');
  const waiting = await handler({});
  assert.ok(Date.now() - started < 1000, 'the panel does not wait for the host');
  assert.equal(waiting.sources.find((s) => s.id === 'ssh:slow').state, 'loading');
  assert.equal(waiting.totals.turns, 1, 'only local records while the host loads');
  assert.equal(mock.changedPosts(), 0);

  release();
  await waitFor(() => mock.changedPosts() === 1);
  const later = await handler({});
  assert.equal(later.sources.find((s) => s.id === 'ssh:slow').state, 'ok');
  assert.equal(later.totals.turns, 2);
  await worker.stop();
});

test('the status bar poll does not wait for an SSH host', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'slow' } });
  const ssh = fakeSsh();
  let release;
  ssh.hold('slow', new Promise((resolve) => (release = resolve)));
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), {
    statusBar: true,
    now: NOON,
    pollMs: 60_000,
    makeSshSource: ssh.make,
  });
  await Promise.race([
    worker.ready,
    sleep(500).then(() => {
      throw new Error('the poll waited for SSH');
    }),
  ]);
  assert.equal(mock.statusUpdates().length, 1);
  release();
  await waitFor(() => mock.changedPosts() === 1);
  await worker.stop();
});

test('usage.refresh forces every source, SSH included', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'box' } });
  const ssh = fakeSsh();
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  const before = scanner.calls.order.length;
  await mock.handlers.get('usage.refresh')({});
  assert.deepEqual(scanner.calls.order.slice(before), ['scan:force']);
  assert.equal(ssh.info.get('box').scans.at(-1), true);
  await worker.stop();
});

test('removing an SSH host closes it and its records leave the report', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'a\nb' } });
  const ssh = fakeSsh();
  ssh.setRecords('a', [usageRecord({ host: 'ssh:a', sessionId: 'a1' })]);
  ssh.setRecords('b', [usageRecord({ host: 'ssh:b', sessionId: 'b1' }), usageRecord({ host: 'ssh:b', sessionId: 'b2' })]);
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  assert.equal((await handler({})).totals.turns, 4);

  mock.settings.sshHosts = 'a';
  const report = await handler({});
  assert.equal(ssh.info.get('b').closes, 1);
  assert.equal(ssh.info.get('a').closes, 0);
  assert.deepEqual(report.sources.map((s) => s.id), ['local', 'ssh:a']);
  assert.equal(report.totals.turns, 2);
  await worker.stop();
});

test('stop flushes the local cache before it closes the SSH sources', async () => {
  const mock = mockOrca({ settings: { sshHosts: 'box' } });
  const scanner = fakeScanner(() => result([usageRecord()]));
  const ssh = fakeSsh({ onClose: (host) => scanner.calls.order.push(`close:${host}`) });
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  await worker.stop();
  assert.deepEqual(scanner.calls.order.slice(-2), ['flush', 'close:box']);
});

test('status and folder entries from the scan show on report.sources, with local warnings for unreadable files', async () => {
  const mock = mockOrca();
  const folder = path.join(os.tmpdir(), 'usage-backup');
  const scanner = fakeScanner(() =>
    result([usageRecord()], false, {
      errors: 2,
      folders: [
        { path: folder, kind: 'claude', state: 'warning', files: 0, records: 0, message: 'Folder not found' },
        { path: `${folder}-codex`, kind: 'codex', source: 'orca', latestRecordAt: '2026-11-03T01:00:00.000Z', state: 'ok', files: 3, records: 4 },
      ],
    }),
  );
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({});
  const [local, missing, present] = report.sources;
  assert.deepEqual([local.id, local.kind, local.label], ['local', 'local', 'This machine']);
  assert.equal(local.state, 'warning');
  assert.equal(local.message, '2 transcript files could not be read');
  assert.equal(local.records, 1);
  assert.deepEqual(new Set(local.agents), new Set(['claude', 'codex']));
  assert.equal(missing.host, 'local');
  assert.equal(present.host, 'local');
  assert.deepEqual([missing.id, missing.kind, missing.label, missing.state, missing.message], ['folder:' + folder, 'folder', folder, 'warning', 'Folder not found']);
  assert.deepEqual([present.id, present.state, present.files, present.records], ['folder:' + folder + '-codex', 'ok', 3, 4]);
  assert.deepEqual([present.provider, present.source, present.latestRecordAt, present.path], ['codex', 'orca', '2026-11-03T01:00:00.000Z', `${folder}-codex`]);
  await worker.stop();
});

test('machine agents exclude missing default probes but retain real and disabled sources', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner(() => result([], false, { folders: [
    { path: '/missing/claude', kind: 'claude', source: 'default', state: 'empty', files: 0, records: 0 },
    { path: '/missing/opencode', kind: 'opencode', source: 'default', state: 'empty', files: 0, records: 0 },
    { path: '/local/codex', kind: 'codex', source: 'default', state: 'off', files: 0, records: 0 },
  ] }));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({});
  assert.deepEqual(report.sources.find((s) => s.id === 'local').agents, ['codex']);
  await worker.stop();
});

test('skipped compressed files show on the This machine status', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner(() => result([usageRecord()], false, { errors: 1, skipped: { zstd: 3, tooLarge: 1 } }));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const [local] = (await mock.handlers.get('usage.report')({})).sources;
  assert.equal(local.state, 'warning');
  assert.equal(local.message, '1 transcript file could not be read; 3 compressed Codex files skipped: zstd unavailable; 1 compressed Codex file skipped: too large');
  await worker.stop();
});

test('scope worktrees keeps only worktree workspaces, with case-insensitive matching on win32', async () => {
  const wt = path.join(os.tmpdir(), 'wt-a');
  const mock = mockOrca({
    workspaces: () => ({
      workspaces: [
        { id: '1', kind: 'worktree', name: 'a', path: wt, branch: 'main', hostId: null },
        { id: '2', kind: 'folder', name: 'notes', path: path.join(os.tmpdir(), 'notes'), branch: null, hostId: null },
      ],
      truncated: false,
    }),
  });
  const { build, options } = recordingBuild();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, build });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({ scope: 'worktrees' });
  assert.deepEqual(options.at(-1).scope, { roots: [wt], caseInsensitive: process.platform === 'win32' });
  assert.equal(report.scopeError, undefined);

  const win = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, build, platform: 'win32' });
  await win.ready;
  await mock.handlers.get('usage.report')({ scope: 'worktrees' });
  assert.equal(options.at(-1).scope.caseInsensitive, true);
  await worker.stop();
  await win.stop();
});

test('scope and hosts filter the report through the real buildReport', async () => {
  const wt = path.join(os.tmpdir(), 'wt-real');
  const mock = mockOrca({ settings: { sshHosts: 'box' }, workspaces: () => ({ workspaces: [{ kind: 'worktree', path: wt }] }) });
  const ssh = fakeSsh();
  ssh.setRecords('box', [usageRecord({ host: 'ssh:box', cwd: wt, sessionId: 'b1' })]);
  const local = [
    usageRecord({ cwd: path.join(wt, 'pkg') }),
    usageRecord({ cwd: path.join(os.tmpdir(), 'elsewhere'), sessionId: 's2' }),
  ];
  const worker = startWorker(mock.orca, fakeScanner(() => result(local)), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  assert.equal((await handler({})).totals.turns, 3);
  assert.equal((await handler({ scope: 'worktrees' })).totals.turns, 2, 'the worktree record on each host');
  assert.deepEqual((await handler({ hosts: ['ssh:box'] })).totals.turns, 1);
  const both = await handler({ scope: 'worktrees', hosts: ['local'] });
  assert.equal(both.totals.turns, 1);
  assert.equal(both.scoped, true);
  await worker.stop();
});

test('scope worktrees with no worktrees passes an empty root list', async () => {
  const mock = mockOrca({ workspaces: () => ({ workspaces: [{ kind: 'folder', path: os.tmpdir() }] }) });
  const { build, options } = recordingBuild();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, build });
  await worker.ready;
  await mock.handlers.get('usage.report')({ scope: 'worktrees' });
  assert.deepEqual(options.at(-1).scope.roots, []);
  await worker.stop();
});

test('scope worktrees falls back to an unscoped report with scopeError when workspace.list fails', async () => {
  const mock = mockOrca({
    workspaces: () => {
      throw new Error('workspace service down');
    },
  });
  const { build, options } = recordingBuild();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, build });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({ scope: 'worktrees' });
  assert.match(report.scopeError, /Worktree scope unavailable: workspace service down/);
  assert.equal(options.at(-1).scope, undefined);
  assert.equal(report.totals.turns, 1);
  await worker.stop();
});

test('scope worktrees reports an unexpected workspace.list reply as scopeError', async () => {
  const mock = mockOrca({ workspaces: () => ['not', 'a', 'reply'] });
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const report = await mock.handlers.get('usage.report')({ scope: 'worktrees' });
  assert.match(report.scopeError, /unexpected workspace.list reply/);
  await worker.stop();
});

test('the project page groups Orca workspaces, keeps unmatched usage apart, and shares the list cache', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'usage-projects-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const app = path.join(os.tmpdir(), 'proj-app');
  const wt = path.join(os.tmpdir(), 'proj-app-wt');
  const site = path.join(os.tmpdir(), 'proj-site');
  const mock = mockOrca({
    focus: { workspaceId: 'w2', branch: 'feat', displayName: 'feat', terminals: [] },
    workspaces: () => ({
      workspaces: [
        { id: 'w1', kind: 'worktree', name: 'main', path: app, branch: 'main', project: 'app', projectId: 'p1', hostId: 'local' },
        { id: 'w2', kind: 'worktree', name: 'feat', path: wt, branch: 'feat', project: 'app', projectId: 'p1', hostId: 'local' },
        { id: 'w3', kind: 'folder', name: 'site', path: site, branch: null, project: 'site', projectId: null, hostId: 'local' },
      ],
      truncated: false,
    }),
  });
  const records = [
    usageRecord({ cwd: path.join(app, 'src'), input: 400 }),
    usageRecord({ cwd: wt, sessionId: 's2', input: 300 }),
    usageRecord({ cwd: path.join(os.tmpdir(), 'loose'), project: 'loose', sessionId: 's3', input: 200 }),
    usageRecord({ cwd: site, sessionId: 's4', input: 100 }),
  ];
  const scanner = fakeScanner(() => result(records));
  const worker = startWorker(mock.orca, scanner, { now: NOON, workspaceFile: path.join(dir, 'workspaces-v1.json') });
  await worker.ready;
  const projects = await mock.handlers.get('usage.projects')({});
  assert.deepEqual(JSON.parse(JSON.stringify(projects)), projects, 'the host refuses undefined values, so the reply must be strict JSON');
  assert.equal(projects.projectCount, 2);
  const appProject = projects.projects.find((project) => project.id === 'p1');
  assert.equal(appProject.name, 'app');
  assert.deepEqual(appProject.workspaces.map((workspace) => workspace.name).sort(), ['feat', 'main']);
  assert.equal(appProject.turns, 2);
  assert.equal(projects.attributed.turns, 3);
  assert.equal(projects.totals.turns, 4);
  const report = await mock.handlers.get('usage.report')({});
  assert.equal(projects.totals.total, report.totals.total);
  assert.equal(mock.callsTo('workspace.list').length, 1, 'the project page and the report share one cached list');
  assert.equal(projects.workspacesTruncated, false);
  assert.deepEqual(projects.focused, { workspaceId: 'w2', branch: 'feat', displayName: 'feat', projectId: 'p1', projectName: 'app', path: wt, hostId: 'local', hostLabel: null, remote: false, matched: true, remoteHasUsage: null });
  assert.equal(projects.remoteAuthorized, false);
  await worker.stop();
});

test('a focused remote workspace is marked remote and only authorized SSH hosts allow its project', async () => {
  const remote = '/home/me/webavatar';
  const rows = () => ({
    workspaces: [{ id: 'w-remote', kind: 'worktree', name: 'main', path: remote, branch: 'main', project: 'webavatar', projectId: 'p-remote', hostId: 'ssh:ssh-h20' }],
    truncated: false,
  });
  const focus = { workspaceId: 'w-remote', branch: 'main', displayName: 'main', terminals: [] };
  let mock = mockOrca({ focus, workspaces: rows });
  let worker = startWorker(mock.orca, fakeScanner(() => result([])), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  let projects = await mock.handlers.get('usage.projects')({});
  assert.equal(projects.remoteAuthorized, false);
  assert.equal(projects.focused.remote, true);
  assert.equal(projects.focused.matched, true);
  assert.equal(projects.focused.projectName, 'webavatar');
  assert.equal(projects.focused.hostId, 'ssh:ssh-h20');
  assert.equal(projects.focused.remoteHasUsage, false);
  await worker.stop();

  mock = mockOrca({ settings: { sshHosts: 'H20' }, focus, workspaces: rows });
  let ssh = fakeSsh();
  ssh.setRecords('H20', []);
  worker = startWorker(mock.orca, fakeScanner(() => result([])), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  projects = await mock.handlers.get('usage.projects')({});
  assert.equal(projects.remoteAuthorized, true);
  assert.equal(projects.focused.remote, true);
  assert.equal(projects.focused.matched, true);
  assert.equal(projects.focused.remoteHasUsage, false);
  await worker.stop();

  mock = mockOrca({ settings: { sshHosts: 'H20' }, focus, workspaces: rows });
  ssh = fakeSsh();
  ssh.setRecords('H20', [usageRecord({ host: 'ssh:H20', cwd: `${remote}/src`, sessionId: 'r1' })]);
  worker = startWorker(mock.orca, fakeScanner(() => result([])), { now: NOON, pollMs: 60_000, makeSshSource: ssh.make });
  await worker.ready;
  projects = await mock.handlers.get('usage.projects')({});
  assert.equal(projects.remoteAuthorized, true);
  assert.equal(projects.focused.remoteHasUsage, true);
  await worker.stop();

  mock = mockOrca({ workspaces: () => ({ workspaces: [], truncated: false }), focus: { workspaceId: 'missing', branch: 'lost', displayName: 'lost', terminals: [] } });
  worker = startWorker(mock.orca, fakeScanner(() => result([])), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  projects = await mock.handlers.get('usage.projects')({});
  assert.equal(projects.focused.matched, false);
  assert.equal(projects.focused.remote, null);
  assert.equal(projects.focused.path, null);
  await worker.stop();
});

test('a worktree Orca no longer lists keeps its usage and is marked archived', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'usage-projects-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const app = path.join(os.tmpdir(), 'proj-app');
  const wt = path.join(os.tmpdir(), 'proj-app-wt');
  const file = path.join(dir, 'workspaces-v1.json');
  const appRow = { id: 'w1', kind: 'worktree', name: 'main', path: app, branch: 'main', project: 'app', projectId: 'p1', hostId: 'local' };
  const wtRow = { id: 'w2', kind: 'worktree', name: 'feat', path: wt, branch: 'feat', project: 'app', projectId: 'p1', hostId: 'local' };
  const records = [usageRecord({ cwd: wt, input: 500 })];

  let mock = mockOrca({ workspaces: () => ({ workspaces: [appRow, wtRow], truncated: false }) });
  let worker = startWorker(mock.orca, fakeScanner(() => result(records)), { now: NOON, workspaceFile: file });
  await worker.ready;
  const first = await mock.handlers.get('usage.projects')({});
  assert.equal(first.projects[0].archived, false);
  assert.equal(first.projects[0].workspaces[0].archived, false);
  await worker.stop();
  const saved = JSON.parse(await fsp.readFile(file, 'utf8'));
  assert.equal(saved.v, 1);
  assert.deepEqual(saved.workspaces.map((workspace) => workspace.id).sort(), ['w1', 'w2']);

  mock = mockOrca({ workspaces: () => ({ workspaces: [appRow], truncated: false }) });
  worker = startWorker(mock.orca, fakeScanner(() => result(records)), { now: NOON, workspaceFile: file });
  await worker.ready;
  const second = await mock.handlers.get('usage.projects')({});
  assert.equal(second.projects[0].archived, false);
  assert.equal(second.projects[0].workspaces[0].archived, true);
  assert.equal(second.projects[0].workspaces[0].name, 'feat');
  assert.equal(second.archivedWorkspaceCount, 1);
  await worker.stop();
});

test('a failed workspace list falls back to the saved map and is reported as stale', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'usage-projects-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const app = path.join(os.tmpdir(), 'proj-app');
  const wt = path.join(os.tmpdir(), 'proj-app-wt');
  const file = path.join(dir, 'workspaces-v1.json');
  const rows = [
    { id: 'w1', kind: 'worktree', name: 'main', path: app, branch: 'main', project: 'app', projectId: 'p1', hostId: 'local' },
    { id: 'w2', kind: 'worktree', name: 'feat', path: wt, branch: 'feat', project: 'app', projectId: 'p1', hostId: 'local' },
  ];
  const records = [usageRecord({ cwd: app }), usageRecord({ cwd: wt, sessionId: 's2' })];
  let mock = mockOrca({ workspaces: () => ({ workspaces: rows }) });
  let worker = startWorker(mock.orca, fakeScanner(() => result(records)), { now: NOON, workspaceFile: file });
  await worker.ready;
  await mock.handlers.get('usage.projects')({});
  await worker.stop();

  mock = mockOrca({ workspaces: () => { throw new Error('workspace service down'); } });
  worker = startWorker(mock.orca, fakeScanner(() => result(records)), { now: NOON, workspaceFile: file });
  await worker.ready;
  const projects = await mock.handlers.get('usage.projects')({});
  assert.match(projects.workspaceError, /workspace service down/);
  assert.equal(projects.projectCount, 1);
  assert.equal(projects.projects[0].workspaces.length, 2);
  await worker.stop();
});

test('usage.projects validates input, forces a rescan when asked, and reports a truncated list', async () => {
  const mock = mockOrca({ workspaces: () => ({ workspaces: [], truncated: true }) });
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.projects');
  assert.equal((await handler({ refresh: true })).workspacesTruncated, true);
  assert.ok(scanner.calls.order.includes('scan:force'));
  await assert.rejects(handler({ refresh: 'yes' }), { code: 'invalid_params' });
  await assert.rejects(handler({ range: 'nope' }), { code: 'invalid_params' });
  await assert.rejects(handler({ hosts: [''] }), { code: 'invalid_params' });
  await worker.stop();
});

test('the workspace list is cached for 30 s', async () => {
  const mock = mockOrca({ workspaces: () => ({ workspaces: [] }) });
  let at = NOON();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: () => at, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  await handler({ scope: 'worktrees' });
  await handler({ scope: 'worktrees', range: '30d' });
  assert.equal(mock.callsTo('workspace.list').length, 1);
  at = new Date(at.getTime() + 31_000);
  await handler({ scope: 'worktrees' });
  assert.equal(mock.callsTo('workspace.list').length, 2);
  await worker.stop();
});

test('the project page answers from a stale workspace list and refreshes it in the background', async () => {
  const path = '/work/a';
  const mock = mockOrca({
    focus: { workspaceId: 'w1', branch: 'main', displayName: 'main', terminals: [] },
    workspaces: () => ({ workspaces: [{ id: 'w1', kind: 'worktree', name: 'main', path, project: 'app', projectId: 'p1', hostId: 'local' }] }),
  });
  let at = NOON();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord({ cwd: path })])), { now: () => at, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.projects');
  await handler({});
  assert.equal(mock.callsTo('workspace.list').length, 1);
  at = new Date(at.getTime() + 31_000);
  const stale = await handler({});
  assert.equal(stale.projectCount, 1, 'the cache answers before the background read finishes');
  await waitFor(() => mock.callsTo('workspace.list').length === 2);
  await handler({});
  assert.equal(mock.callsTo('workspace.list').length, 2, 'the refreshed list is reused');
  await worker.stop();
});

test('a focus change only refreshes the workspace list when the workspace is new', async () => {
  const path = '/work/a';
  const mock = mockOrca({
    workspaces: () => ({ workspaces: [{ id: 'w1', kind: 'worktree', name: 'main', path, project: 'app', projectId: 'p1', hostId: 'local' }] }),
  });
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord({ cwd: path })])), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const handler = mock.handlers.get('usage.projects');
  await handler({});
  mock.emit('workspace.changed', { context: { workspaceId: 'w1', branch: 'main', displayName: 'main', terminals: [] } });
  await handler({});
  assert.equal(mock.callsTo('workspace.list').length, 1, 'the known workspace keeps the cached list');
  mock.emit('workspace.changed', { context: { workspaceId: 'w2', branch: 'new', displayName: 'new', terminals: [] } });
  await handler({});
  assert.equal(mock.callsTo('workspace.list').length, 2, 'an unknown workspace reads a fresh list');
  await worker.stop();
});

test('hosts and scope are passed through to buildReport, and scope all asks for no scope', async () => {
  const mock = mockOrca();
  const { build, options } = recordingBuild();
  const worker = startWorker(mock.orca, fakeScanner(() => result([usageRecord()])), { now: NOON, pollMs: 60_000, build });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  await handler({ hosts: ['local', 'ssh:box'], range: '30d' });
  assert.deepEqual(options.at(-1).hosts, ['local', 'ssh:box']);
  assert.equal(options.at(-1).range, '30d');
  assert.equal('scope' in options.at(-1), false);
  await handler({ scope: 'all' });
  assert.equal('scope' in options.at(-1), false);
  assert.equal('hosts' in options.at(-1), false);
  await worker.stop();
});

test('activate scans the real roots and deactivate flushes the cache under the cache dir', async (t) => {
  const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'usage-worker-')));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const env = {
    HOME: base,
    USERPROFILE: base,
    XDG_CACHE_HOME: path.join(base, 'cache'),
    LOCALAPPDATA: path.join(base, 'local'),
    XDG_CONFIG_HOME: path.join(base, 'config'),
    CLAUDE_CONFIG_DIR: path.join(base, 'claude'),
    CODEX_HOME: path.join(base, 'codex'),
    ORCA_USER_DATA_PATH: path.join(base, 'orca-user-data'),
  };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);

  const projectDir = path.join(env.CLAUDE_CONFIG_DIR, 'projects', 'pyrosome');
  await fsp.mkdir(projectDir, { recursive: true });
  const line = JSON.stringify({
    type: 'assistant',
    timestamp: new Date().toISOString(),
    requestId: 'r1',
    sessionId: 's1',
    cwd: '/work/pyrosome',
    message: {
      id: 'm1',
      model: 'claude-sonnet-4-5',
      usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  await fsp.writeFile(path.join(projectDir, 'session-1.jsonl'), `${line}\n`);

  const mock = mockOrca();
  await activate(mock.orca);
  try {
    const report = await mock.handlers.get('usage.report')({ range: '30d' });
    assert.equal(report.totals.turns, 1);
    assert.equal(report.totals.total, 3);
    assert.equal(report.sources[0].id, 'local');
  } finally {
    await deactivate();
  }

  const cache = JSON.parse(await fsp.readFile(path.join(cacheDir(), 'scan-cache-v6.json'), 'utf8'));
  assert.equal(cache.version, 6);
  assert.equal(Object.keys(cache.files).length, 1);
});

test('an agent finishing a turn triggers one forced local rescan after it settles', async () => {
  const mock = mockOrca();
  const scanner = fakeScanner(() => result([usageRecord()]));
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, agentSettleMs: 20 });
  await worker.ready;
  const before = scanner.calls.order.length;
  mock.emit('agent.status.changed', { state: 'working', paneKey: 'p', receivedAt: 1 });
  mock.emit('agent.status.changed', { state: 'done', paneKey: 'p', receivedAt: 2 });
  mock.emit('agent.status.changed', { state: 'done', paneKey: 'q', receivedAt: 3 });
  await sleep(80);
  assert.deepEqual(scanner.calls.order.slice(before), ['scan:force'], 'one forced scan for the burst');
  assert.equal(mock.statusUpdates().length, 2, 'status bar updated again');
  mock.emit('agent.status.changed', { state: 'working', paneKey: 'p', receivedAt: 4 });
  await sleep(40);
  assert.equal(scanner.calls.order.length, before + 1, 'working does not rescan');
  await worker.stop();
  assert.equal(mock.disposed, 2, 'both subscriptions disposed on stop');
});

test('switching the focused workspace posts usage.focus only when the workspace changes', async () => {
  const mock = mockOrca();
  const worker = startWorker(mock.orca, fakeScanner(), { now: NOON, pollMs: 60_000 });
  await worker.ready;
  const focusPosts = () => mock.posts.filter(([name]) => name === 'usage.focus');
  mock.emit('workspace.changed', { context: { workspaceId: 'a', branch: 'x', displayName: 'x', terminals: [] } });
  assert.equal(focusPosts().length, 1);
  assert.equal(focusPosts()[0][1].workspaceId, 'a');
  mock.emit('workspace.changed', { context: { workspaceId: 'a', terminals: [{ id: 't' }] } });
  assert.equal(focusPosts().length, 1, 'terminal churn in the same workspace does not notify');
  mock.emit('workspace.changed', { context: { workspaceId: 'b' } });
  assert.equal(focusPosts().length, 2);
  mock.emit('workspace.changed', { context: null });
  assert.equal(focusPosts().length, 3);
  mock.emit('workspace.changed', { context: { branch: 'c', displayName: 'c' } });
  assert.equal(focusPosts().length, 4, 'a context without an id is tracked by branch and name');
  mock.emit('workspace.changed', { context: { branch: 'c', displayName: 'c' } });
  assert.equal(focusPosts().length, 4);
  await worker.stop();
  assert.ok(mock.disposed >= 2, 'both event subscriptions are disposed');
});

test('statusText shows today tokens, cost and cache hit rate', async () => {
  const { statusText } = await import('../src/worker.mjs');
  const t = statusText({ today: { total: 4_200_000_000, costUsd: 271.9 }, daily: [{ input: 10, cacheRead: 990, cacheWrite: 0 }] });
  assert.equal(t.text, '4.2B today');
  assert.equal(t.tooltip, 'Today: 4.2B tokens · $271.90 est. · 99.0% cache hits. Click to show or hide the sidebar.');
  assert.match(statusText({}).tooltip, /no cache use yet/);
});

test('usage.report builds a new Report after local midnight even when the records are unchanged', async () => {
  const mock = mockOrca();
  const { build, options } = recordingBuild();
  let clock = new Date(2026, 10, 3, 23, 59, 0);
  const same = result([usageRecord()]);
  const worker = startWorker(mock.orca, fakeScanner(() => same), { now: () => clock, pollMs: 60_000, build });
  await worker.ready;
  const handler = mock.handlers.get('usage.report');
  await handler({ range: '7d' });
  const built = options.length;
  clock = new Date(2026, 10, 3, 23, 59, 30);
  await handler({ range: '7d' });
  assert.equal(options.length, built, 'same day: reused');
  clock = new Date(2026, 10, 4, 0, 0, 30);
  await handler({ range: '7d' });
  assert.equal(options.length, built + 1, 'a new day: rebuilt');
  assert.equal(options.at(-1).now.getDate(), 4);
  await worker.stop();
});

test('model, date and cache options are validated, passed through and cache isolated', async () => {
  const mock = mockOrca();
  const { build, options } = recordingBuild();
  const current = result([usageRecord()]);
  const worker = startWorker(mock.orca, fakeScanner(() => current), { now: NOON, pollMs: 60_000, build });
  try {
    await worker.ready;
    const report = mock.handlers.get('usage.report');
    const base = { range: 'custom', startDate: '2026-11-01', endDate: '2026-11-02', models: ['z', 'a', 'z'], includeCache: false };
    await report(base);
    assert.deepEqual(options.at(-1).models, ['a', 'z']);
    assert.equal(options.at(-1).startDate, base.startDate);
    assert.equal(options.at(-1).endDate, base.endDate);
    assert.equal(options.at(-1).includeCache, false);
    const count = options.length;
    await report({ ...base, models: ['a', 'z'] });
    assert.equal(options.length, count, 'equivalent model sets hit cache');
    for (const delta of [{ models: ['a'] }, { startDate: '2026-10-31' }, { endDate: '2026-11-03' }, { includeCache: true }]) await report({ ...base, ...delta });
    assert.equal(options.length, count + 4);
    for (const handler of [report, mock.handlers.get('usage.refresh')]) {
      for (const bad of [{ models: null }, { models: [''] }, { includeCache: 1 }, { range: 'custom' }, { ...base, startDate: '2026-02-30' }, { ...base, endDate: '2026-11-04' }, { ...base, startDate: '2026-11-03' }]) await assert.rejects(handler(bad), { code: 'invalid_params' });
    }
  } finally { await worker.stop(); }
});

test('sources.toggle keeps the turned-off folders in the disabledFolders setting and the scanner gets them', async () => {
  const home = path.join(os.tmpdir(), 'usage-home');
  const mock = mockOrca({ settings: { disabledFolders: '# kept comment\n~/old' } });
  const scanner = fakeScanner(() => result([]));
  // The real platform, so ~ expands with the same separator path.join uses below.
  const worker = startWorker(mock.orca, scanner, { now: NOON, pollMs: 60_000, home, platform: process.platform });
  try {
    await worker.ready;
    const toggle = mock.handlers.get('sources.toggle');
    assert.deepEqual(await toggle({ path: '/data/.codex', enabled: false }), { disabled: ['~/old', '/data/.codex'] });
    assert.equal(mock.settings.disabledFolders, '~/old\n/data/.codex');
    await mock.handlers.get('usage.report')({});
    assert.deepEqual(scanner.calls.roots.at(-1).disabled, [path.join(home, 'old'), '/data/.codex']);
    assert.deepEqual(await toggle({ path: path.join(home, 'old'), enabled: true }), { disabled: ['/data/.codex'] });
    const writes = mock.callsTo('settings.set').length;
    await toggle({ path: '/data/.codex', enabled: false });
    assert.equal(mock.callsTo('settings.set').length, writes, 'an unchanged list is not written again');
    for (const bad of [null, {}, { path: '', enabled: true }, { path: '/a\n/b', enabled: false }, { path: '/a', enabled: 'no' }]) {
      await assert.rejects(toggle(bad), { code: 'invalid_params' });
    }
  } finally {
    await worker.stop();
  }
});
