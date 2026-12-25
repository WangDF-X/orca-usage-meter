import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = fileURLToPath(new URL('../', import.meta.url))

function sampleReport(range = '7d', includeCache = true) {
  const daily = Array.from({ length: 7 }, (_, i) => ({ day: `2026-10-${String(28 + i).padStart(2, '0')}`.replace('2026-10-32', '2026-11-01').replace('2026-10-33', '2026-11-02').replace('2026-10-34', '2026-11-03'), input: 1000 * i, output: 500 * i, cacheRead: 9000 * i, cacheWrite: 300 * i, total: 10800 * i, costUsd: i }))
  const report = {
    includeCache, startDate: '2026-10-28', endDate: '2026-11-03', models: ['claude-opus-5-5', 'gpt-5-codex'],
    byDayModel: [
      { day: '2026-11-03', provider: 'codex', model: 'gpt-5-codex', input: 10000, output: 2000, cacheRead: 500, cacheWrite: 80, total: includeCache ? 12580 : 12000 },
      { day: '2026-11-02', provider: 'claude', model: 'claude-opus-5-5', input: 1234567, output: 4000, cacheRead: 20000, cacheWrite: 90, total: includeCache ? 1258657 : 1238567 },
    ],
    generatedAt: '2026-11-03T20:23:29.000Z', range, providers: ['claude', 'codex'],
    totals: { input: 21000, output: 10500, cacheRead: 189000, cacheWrite: 6300, total: 226800, costUsd: 21, cacheSavingsUsd: 12.5, hasUnpriced: true, sessions: 3, turns: 42, cacheReuseRate: 0.9 },
    today: { total: 64800, costUsd: 6 },
    daily,
    calendar: Array.from({ length: 182 }, (_, i) => ({ day: new Date(2026, 4, 5 + i).toLocaleDateString('en-CA'), total: i % 4 ? i * 10 : 0 })),
    punchCard: Array.from({ length: 168 }, (_, i) => i % 7),
    byModel: [{ model: 'claude-opus-5-5', provider: 'claude', total: 200000, costUsd: 20, share: 0.88, sessions: 2 }, { model: 'gpt-5-codex', provider: 'codex', total: 26800, costUsd: null, share: 0.12, sessions: 1 }],
    byProject: [{ project: 'pyrosome', total: 226800, costUsd: 21, share: 1, sessions: 3 }],
    byProvider: [{ provider: 'claude', total: 200000, costUsd: 20, share: 0.88 }, { provider: 'codex', total: 26800, costUsd: null, share: 0.12 }],
    streak: { current: 6, longest: 9 },
    hosts: ['local', 'ssh:devbox'],
    byHost: [{ host: 'local', total: 200000, costUsd: 20, share: 0.88, sessions: 2, turns: 30 }, { host: 'ssh:devbox', total: 26800, costUsd: 1, share: 0.12, sessions: 1, turns: 12 }],
    sources: [
      { id: 'local', kind: 'local', label: 'This machine', state: 'ok', files: 10, records: 30, lastScanAt: new Date().toISOString(), ms: 40 },
      { id: 'ssh:devbox', kind: 'ssh', label: 'devbox', state: 'error', files: 3, records: 12, lastScanAt: null, ms: 900, message: 'SSH login was refused.' },
    ],
    peakDay: { day: '2026-11-03', total: 64800 },
  }
  if (!includeCache) {
    report.totals.total = report.totals.input + report.totals.output
    for (const day of report.daily) day.total = day.input + day.output
    report.today.total = 9000
    report.peakDay.total = 9000
  }
  return report
}

function sampleProjects(range = '7d') {
  const days = ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03']
  const daily = (values) => days.map((day, i) => ({ day, total: values[i] ?? 0, costUsd: (values[i] ?? 0) / 100000 }))
  const totals = (total, costUsd, sessions, turns) => ({
    input: Math.round(total * 0.2), output: Math.round(total * 0.1), cacheRead: Math.round(total * 0.6), cacheWrite: Math.round(total * 0.1),
    total, costUsd, hasUnpriced: false, sessions, turns,
  })
  return {
    generatedAt: '2026-11-03T20:23:29.000Z', range, includeCache: true, startDate: '2026-10-28', endDate: '2026-11-03',
    focused: { workspaceId: 'w3', branch: null, displayName: 'site', projectId: 'p2', path: '/work/site' },
    models: ['claude-opus-5-5', 'gpt-5-codex'], providers: ['claude', 'codex'], hosts: ['local', 'ssh:devbox'],
    totals: totals(1_200_000, 12.5, 4, 20), attributed: totals(1_000_000, 10.5, 3, 16),
    projectCount: 2, workspaceCount: 3, archivedWorkspaceCount: 1,
    projects: [
      {
        id: 'p1', name: 'orca-usage-meter', kind: 'git', hostId: 'local', archived: false, path: null,
        ...totals(800_000, 8, 2, 12), lastAt: '2026-11-03T09:00:00.000Z', daily: daily([0, 80_000, 120_000, 0, 200_000, 160_000, 240_000]),
        models: [{ model: 'claude-opus-5-5', provider: 'claude', ...totals(800_000, 8, 2, 12), share: 1 }],
        agents: [{ provider: 'claude', ...totals(800_000, 8, 2, 12), share: 1 }],
        workspaces: [
          { id: 'w1', name: 'main', kind: 'worktree', branch: 'main', path: '/work/a', hostId: 'local', archived: false, ...totals(500_000, 5, 1, 8), lastAt: '2026-11-03T09:00:00.000Z', daily: daily([0, 50_000, 80_000, 0, 120_000, 100_000, 150_000]), models: [{ model: 'claude-opus-5-5', provider: 'claude', ...totals(500_000, 5, 1, 8), share: 1 }] },
          { id: 'w2', name: 'feat-x', kind: 'worktree', branch: 'feat/x', path: '/work/b', hostId: 'local', archived: true, ...totals(300_000, 3, 1, 4), lastAt: '2026-11-01T09:00:00.000Z', daily: daily([0, 30_000, 40_000, 0, 80_000, 60_000, 90_000]), models: [{ model: 'claude-opus-5-5', provider: 'claude', ...totals(300_000, 3, 1, 4), share: 1 }] },
        ],
        workspaceCount: 2, archivedWorkspaceCount: 1,
      },
      {
        id: 'p2', name: 'site', kind: 'folder', hostId: 'local', archived: false, path: null,
        ...totals(200_000, 2.5, 1, 4), lastAt: '2026-11-02T09:00:00.000Z', daily: daily([0, 0, 0, 50_000, 0, 150_000, 0]),
        models: [{ model: 'gpt-5-codex', provider: 'codex', ...totals(200_000, 2.5, 1, 4), share: 1 }],
        agents: [{ provider: 'codex', ...totals(200_000, 2.5, 1, 4), share: 1 }],
        workspaces: [{ id: 'w3', name: 'site', kind: 'folder', branch: null, path: '/work/site', hostId: 'local', archived: false, ...totals(200_000, 2.5, 1, 4), lastAt: '2026-11-02T09:00:00.000Z', daily: daily([0, 0, 0, 50_000, 0, 150_000, 0]), models: [{ model: 'gpt-5-codex', provider: 'codex', ...totals(200_000, 2.5, 1, 4), share: 1 }] }],
        workspaceCount: 1, archivedWorkspaceCount: 0,
      },
    ],
    unattributed: {
      totals: totals(200_000, 2, 1, 4),
      projects: [{ name: 'scratch', ...totals(200_000, 2, 1, 4), lastAt: '2026-11-01T12:00:00.000Z' }],
      more: 0,
    },
  }
}

function fakeDom() {  const els = new Map()
  const opened = new Set(['trend-section', 'mix-section', 'ranking-section', 'session-context-section', 'session-performance-section', 'session-activity-section', 'session-models'])
  const make = (id) => ({
    id, html: '', writes: 0, open: opened.has(id), lastElementChild: {}, textContent: '', value: '', focus() {}, hidden: false, checked: true, dataset: {}, style: {},
    get innerHTML() { return this.html }, set innerHTML(html) { this.writes++; this.html = html },
    classList: { add() {}, remove() {}, toggle() {} },
    attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, getAttribute(k) { return this.attrs[k] },
    listeners: {}, addEventListener(t, f) { this.listeners[t] = f },
    showModal() { this.open = true }, close() { this.open = false; this.listeners.close?.() },
    querySelector() { return null }, querySelectorAll() { return [] }, getBoundingClientRect: () => ({ width: 100, height: 40 }),
  })
  return {
    els,
    document: { getElementById: (id) => (els.has(id) ? els.get(id) : (els.set(id, make(id)), els.get(id))), addEventListener() {} },
  }
}

function switchTo(els, dashboardMode) {
  els.get('dashboard-mode').listeners.click({ target: { closest: () => ({ dataset: { dashboardMode } }) } })
}

test('built panel is a single classic script with no module syntax', () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root })
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert.equal(scripts.length, 1)
  assert.ok(!/^\s*(import|export) /m.test(scripts[0]))
  assert.ok(!/<script src|<link /.test(html), 'no external resources')
  assert.match(html, /connect-src 'none'/)
})

test('both scopes share animated statistics and global usage has no measure switch', () => {
  const html = readFileSync(new URL('../src/panel/panel.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /id="metric"|data-metric=|global-hero/)
  assert.ok(html.indexOf('id="ranges"') < html.indexOf('id="kpis"'))
  assert.doesNotMatch(html, /id="daily-cost"|id="cost-trend"/)
  assert.doesNotMatch(html, /id="selection-summary"/)
  assert.doesNotMatch(html, /id="global-title"/)
  assert.match(html, /class="usage-query"/)
  assert.doesNotMatch(html, /id="range-label"/)
  assert.match(html, /class="range-nav" role="radiogroup" aria-label="Range"/)
  assert.match(html, /data-i18n="toolbar.filterConditions"/)
  assert.match(html, /data-i18n="session.tab"/, 'the session tab uses its short label')
  assert.match(html, /id="prices-pop"/, 'price updates live in the header popover')
  assert.ok(html.indexOf('id="prices"') < html.indexOf('id="session-panel"'), 'the price line sits in the top controls')
  assert.ok(html.indexOf('class="footnote muted"') > html.indexOf('id="projects-panel"'), 'the source note follows all three views')
  assert.doesNotMatch(html.slice(html.indexOf('id="global-panel"'), html.indexOf('id="projects-panel"')), /id="prices"|class="footnote/, 'prices and the source note are not buried in Global usage')
  const modes = [...html.matchAll(/data-dashboard-mode="(\w+)"/g)].map((m) => m[1])
  assert.deepEqual(modes, ['session', 'projects', 'global'], 'Projects sits between the session and global views')
  assert.match(html, /class="range-nav"/)
  assert.ok(html.indexOf('id="sources"') < html.indexOf('id="kpis"'))
  assert.ok(html.indexOf('id="projects-panel"') < html.indexOf('id="projects-toolbar"'), 'the project date range lives inside the project card')
  assert.ok(html.indexOf('id="project-title"') < html.indexOf('id="projects-toolbar"'), 'the project name sits above the date range')
  const projectPanel = html.slice(html.indexOf('id="projects-panel"'), html.indexOf('id="session-picker"'))
  assert.match(projectPanel, /id="project-ranges"/)
  assert.doesNotMatch(projectPanel, /id="sources"|id="filters-btn"|id="chips"/, 'the project range has no data-source or filter controls')
  const css = readFileSync(new URL('../src/panel/panel.css', import.meta.url), 'utf8')
  const queryStyle = css.match(/\.usage-query \{([^}]+)\}/)[1]
  assert.doesNotMatch(queryStyle, /background|border|padding/, 'controls are not a separate visual card')
  assert.match(css, /\.query-actions \{[^}]*display: grid;[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/, 'source controls must not reserve a phantom flex-wrap row')
  assert.equal(html.match(/class="usage-hero"/g).length, 3)
  assert.match(html, /id="session-banner" aria-hidden="true"/)
  assert.match(html, /id="banner" aria-hidden="true"/)
  assert.match(html, /id="project-banner" aria-hidden="true"/)
  assert.doesNotMatch(html, /id="project-picker"|id="project-choose"|id="project-unattributed"/, 'Projects follows the current project; there is no picker or unattributed view')
  for (const id of ['trend-section', 'mix-section', 'ranking-section']) {
    assert.match(html, new RegExp(`<details[^>]+id="${id}" open`))
  }
})

test('the global panel requests a report on first use and defers folded sections', async () => {
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const { els, document } = fakeDom()
  const banner = document.getElementById('banner')
  banner.parentElement = { clientWidth: 360, clientHeight: 360, lastElementChild: { offsetTop: 184 } }
  banner.getAnimations = () => []
  const calls = []
  const orca = {
    plugin: { request: async (name, input) => { calls.push([name, input]); return name === 'prices.status' ? null : sampleReport(input.range, input.includeCache) }, on() {} },
    on() {},
  }
  const ctx = vm.createContext({ document, orca, window: { innerWidth: 800, innerHeight: 600 }, console, Date, Intl, JSON, Math })
  vm.runInContext(script, ctx)
  assert.deepEqual(calls, [], 'no usage or price requests for an empty session view')
  switchTo(els, 'global')
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(JSON.stringify(calls.find(([name]) => name === 'usage.report')), JSON.stringify(['usage.report', { range: '7d', includeCache: true }]))
  const get = (id) => els.get(id)
  assert.match(get('global-primary').innerHTML, /226\.8k/)
  assert.match(get('global-secondary').innerHTML, /Cache hit rate/)
  assert.match(get('global-secondary').innerHTML, /reuse/)
  assert.match(get('global-secondary').innerHTML, /\$12\.50 saved/)
  assert.match(get('global-primary').innerHTML, /\$21\.00\+/)
  assert.match(get('daily').innerHTML, /<svg/)
  assert.equal(els.has('punch'), false)
  get('rhythm-section').open = true
  get('rhythm-section').listeners.toggle()
  assert.match(get('punch').innerHTML, /<circle/)
  assert.match(get('donut').innerHTML, /stroke-dasharray/)
  assert.match(get('ranking-list-wrap').innerHTML, /claude-opus-5-5/)
  assert.match(get('ranking-list-wrap').innerHTML, /global-rank-bar-fill/)
  assert.match(get('ov-providers').innerHTML, /Claude Code/)
  assert.match(banner.innerHTML, /viewBox="0 0 90 90"/)
  assert.match(banner.innerHTML, /crispEdges/)
  assert.match(get('daily').innerHTML, /class="token-area"/)
  assert.match(get('daily').innerHTML, /class="cost-line"/)
  assert.match(get('daily-sub').textContent, /Left: Tokens · Right: Cost/)
  assert.match(get('providers').innerHTML, /Codex/)
  assert.equal(get('content').hidden, false)
  assert.match(get('hosts').innerHTML, /devbox/)
  assert.equal(get('sec-hosts').hidden, false)
  assert.equal(get('sec-providers').hidden, false)
  assert.equal(get('chips').innerHTML, '', 'no chips while every filter is at its default')
  assert.equal(get('filters-count').hidden, true)
  assert.match(get('hosts').innerHTML, /This machine/)
  assert.match(get('sources').innerHTML, /src error/)
  assert.match(get('notice').textContent, /SSH login was refused/)
  assert.equal(get('ov-hosts-wrap').hidden, false)
  get('trend-mode').listeners.click({ target: { closest: () => ({ dataset: { trendMode: 'provider' } }) } })
  assert.match(get('daily').innerHTML, /<path d="M/)
  get('trend-mode').listeners.click({ target: { closest: () => ({ dataset: { trendMode: 'calendar' } }) } })
  assert.match(get('daily').innerHTML, /cell q4/)
  assert.equal(get('calendar-scale').hidden, false)
  get('bd-mode').listeners.click({ target: { closest: () => ({ dataset: { mode: 'project' } }) } })
  assert.match(get('ranking-list-wrap').innerHTML, /pyrosome/)
  assert.equal(banner.writes, 1, 'local interactions keep the animated ocean intact')
  assert.match(html, /data-range="7d" aria-checked="true">7d/)
  assert.match(html, /data-range="1d" aria-checked="false" tabindex="-1">Today/)
  get('ranges').listeners.click({ target: { closest: () => ({ dataset: { range: '1d', includeCache: true } }) } })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(['usage.report', { range: '1d', includeCache: true }]))
  get('ranges').listeners.click({ target: { closest: () => ({ dataset: { range: '7d', includeCache: true } }) } })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(['usage.report', { range: '7d', includeCache: true }]))
})

test('panel shows an error state when the worker fails', async () => {
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const { els, document } = fakeDom()
  const orca = { plugin: { request: async () => { throw new Error('unavailable') }, on() {} }, on() {} }
  vm.runInContext(script, vm.createContext({ document, orca, window: {}, console, Date, Intl, JSON, Math }))
  switchTo(els, 'global')
  await new Promise((r) => setTimeout(r, 20))
  assert.match(els.get('status').textContent, /unavailable/)
  assert.equal(els.get('status').hidden, false)
})

async function mountPanel(makeReport = (input) => sampleReport(input.range, input.includeCache), settings, makeSessions, storedKey, priceStatus, makeProjects) {
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const { els, document } = fakeDom()
  const calls = []
  const pluginEvents = {}
  const prices = []
  const orca = { plugin: { request: async (name, input) => {
    if (name.startsWith('prices.')) { prices.push(name); return priceStatus?.() ?? null }
    calls.push(JSON.parse(JSON.stringify({ name, input })))
    if (name === 'usage.projects') return makeProjects ? makeProjects(input) : makeReport(input)
    return name === 'usage.sessions' ? makeSessions(input) : makeReport(input)
  }, on(name, handler) { pluginEvents[name] = handler } }, on() {}, settings }
  const localStorage = { getItem: (key) => key === 'usage-insights.selected-session' ? storedKey : null }
  const viewport = { innerWidth: 320, innerHeight: 600 }
  const events = {}
  vm.runInContext(script, vm.createContext({ document, localStorage, orca, window: viewport, addEventListener: (name, handler) => { events[name] = handler }, console, Date, Intl, JSON, Math, setTimeout, clearTimeout }))
  if (!makeSessions) switchTo(els, 'global')
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  await settle()
  const get = (id) => document.getElementById(id)
  const click = (id, dataset) => get(id).listeners.click({ target: { closest: () => ({ dataset }) } })
  return { calls, prices, get, click, settle, viewport, events, pluginEvents }
}

test('the header price button opens the price popover on the session view', async () => {
  const status = () => ({ version: 'v', asOf: '2026-11-11', overlay: null, canUndo: false, overrides: null })
  const { get, settle, prices } = await mountPanel(undefined, undefined, () => ({ selected: null }), undefined, status)
  assert.deepEqual(prices, [])
  get('prices-btn').listeners.click()
  await settle()
  assert.equal(get('prices-pop').hidden, false)
  assert.equal(get('prices-btn').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(prices, ['prices.status'])
  assert.equal(get('prices').hidden, false)
  assert.match(get('prices').innerHTML, /2026-11-11/)
  get('prices-close').listeners.click()
  assert.equal(get('prices-pop').hidden, true)
  assert.equal(get('prices-btn').getAttribute('aria-expanded'), 'false')
})

test('restore, search, refresh and background updates request only the data needed by the visible scope', async () => {
  const key = 'saved-session'
  const { calls, prices, click, get, settle, pluginEvents } = await mountPanel(undefined, undefined, () => ({ selected: null }), key)
  const selection = { name: 'usage.sessions', input: { selected: key } }
  assert.deepEqual(calls, [selection])
  assert.deepEqual(prices, [])
  click('session-choose')
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { query: '', offset: 0 } })
  get('session-picker').close()
  await get('refresh').listeners.click()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { selected: key, refresh: true } })
  await pluginEvents['usage.changed']()
  assert.deepEqual(calls.at(-1), selection)
  assert.equal(get('global-primary').writes, 0)
  click('dashboard-mode', { dashboardMode: 'global' })
  await settle()
  assert.deepEqual(prices, ['prices.status'])
  click('ranges', { range: '30d' })
  await settle()
  assert.deepEqual(calls.slice(4).map(c => c.name), ['usage.report', 'usage.report'])
  click('dashboard-mode', { dashboardMode: 'session' })
  click('dashboard-mode', { dashboardMode: 'global' })
  await settle()
  assert.equal(calls.length, 6, 'switching between fresh views needs no requests')
  await pluginEvents['usage.changed']()
  assert.equal(calls.at(-1).name, 'usage.report')
  assert.equal(prices.length, 1, 'usage updates do not re-fetch price metadata')
  await get('refresh').listeners.click()
  assert.equal(calls.at(-1).name, 'usage.refresh')
  click('dashboard-mode', { dashboardMode: 'session' })
  await settle()
  assert.deepEqual(calls.at(-1), selection)
})

test('late price metadata, price events and local overrides refresh the price line independently of the charts', async () => {
  let version = 'a'
  const pending = []
  const { get, click, settle, prices, pluginEvents } = await mountPanel(
    () => ({ ...sampleReport(), prices: { version } }), undefined, undefined, null,
    () => new Promise(resolve => pending.push(resolve)),
  )
  click('dashboard-mode', { dashboardMode: 'session' })
  pending.shift()({ version, asOf: '2026-10-01' })
  await settle()
  assert.ok(get('prices').writes > 0, 'the header price line updates even while the session view is open')
  assert.match(get('prices').innerHTML, /2026-10-01/)
  click('dashboard-mode', { dashboardMode: 'global' })
  assert.match(get('prices').innerHTML, /2026-10-01/)
  assert.equal(get('daily').writes, 1, 'late prices alone do not redraw the report')
  version = 'b'
  await pluginEvents['usage.changed']({ pricesChanged: true })
  assert.equal(prices.length, 2, 'the new report shares the pending status read')
  pending.shift()({ version, asOf: '2026-10-02' })
  await settle()
  assert.match(get('prices').innerHTML, /2026-10-02/)
  version = 'c'
  await get('refresh').listeners.click()
  pending.shift()({ version, asOf: '2026-10-03' })
  await settle()
  assert.match(get('prices').innerHTML, /2026-10-03/)
  assert.equal(prices.length, 3)
})

test('a late report waits for visibility and rapid range changes draw only the final result', async () => {
  const pending = []
  const { get, click, settle, calls } = await mountPanel(() => new Promise(resolve => pending.push(resolve)))
  click('dashboard-mode', { dashboardMode: 'session' })
  pending.shift()(sampleReport())
  await settle()
  assert.equal(get('daily').writes, 0)
  assert.equal(get('refresh').disabled, false)
  click('dashboard-mode', { dashboardMode: 'global' })
  assert.equal(get('daily').writes, 1)
  get('mix-section').open = false
  for (const range of ['1d', '90d', '30d']) click('ranges', { range })
  pending.shift()(sampleReport('1d'))
  await settle()
  assert.deepEqual(calls.map(c => c.input.range), ['7d', '1d', '30d'])
  assert.equal(get('daily').writes, 1)
  pending.shift()(sampleReport('30d'))
  await settle()
  assert.equal(get('daily').writes, 2)
  assert.equal(get('donut').writes, 1)
  get('mix-section').open = true
  get('mix-section').listeners.toggle()
  assert.equal(get('donut').writes, 2)
  assert.equal(get('daily').writes, 2)
})

test('global panel reminds to authorize SSH hosts when remote data is missing', async () => {
  let mounted = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources = report.sources.filter((source) => source.kind !== 'ssh')
    return report
  })
  assert.equal(mounted.get('remote-hint').hidden, false)
  assert.match(mounted.get('remote-hint').textContent, /Add SSH hosts in Settings → Plugins → Usage Meter → SSH hosts/)
  assert.match(mounted.get('remote-hint').textContent, /Key or ssh-agent/)
  mounted = await mountPanel()
  assert.equal(mounted.get('remote-hint').hidden, false)
  assert.match(mounted.get('remote-hint').textContent, /Remote data could not be read from devbox/)
  assert.match(mounted.get('remote-hint').textContent, /Settings → Plugins → Usage Meter → SSH hosts/)
  mounted = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources[1] = { ...report.sources[1], state: 'ok', message: '' }
    return report
  })
  assert.equal(mounted.get('remote-hint').hidden, true)
})

test('session picker reminds about SSH host setup for an unauthorized remote workspace', async () => {
  const workspace = { name: 'main', project: 'Console UI', hostLabel: 'devbox', remote: true, remoteAuthorized: false }
  const { get, settle } = await mountPanel(undefined, undefined, () => ({ workspace, choices: [], previousOffset: null, nextOffset: null }))
  get('session-choose').listeners.click()
  await settle()
  assert.equal(get('session-remote-hint').hidden, false)
  assert.match(get('session-remote-hint').textContent, /Add its SSH host in Settings → Plugins → Usage Meter → SSH hosts/)
  assert.match(get('session-remote-hint').textContent, /ssh-agent/)
  assert.match(get('session-picker-status').textContent, /No sessions with recorded usage in this workspace/)
})

test('session picker explains an unavailable or empty focused workspace', async () => {
  let reply = { workspace: null, choices: [], previousOffset: null, nextOffset: null }
  const { get, settle } = await mountPanel(undefined, undefined, () => reply)
  get('session-choose').listeners.click()
  await settle()
  assert.equal(get('session-picker-status').hidden, false)
  assert.match(get('session-picker-status').textContent, /Could not determine the current Orca workspace/)
  assert.equal(get('session-path').innerHTML, '')
  get('session-picker').close()
  reply = { workspace: { name: 'main', project: 'app', hostLabel: null, remote: false, remoteAuthorized: false }, choices: [], previousOffset: null, nextOffset: null }
  get('session-choose').listeners.click()
  await settle()
  assert.match(get('session-picker-status').textContent, /No sessions with recorded usage in this workspace/)
  assert.match(get('session-path').innerHTML, /Current workspace[\s\S]*app[\s\S]*main/)
})

test('an open session picker reloads at offset 0 and clears stale breadcrumb on failure when focus changes', async () => {
  const workspace = { name: 'main', project: 'app', hostLabel: null, remote: false, remoteAuthorized: false }
  const session = { key: 'k', id: 's1', provider: 'claude', host: 'local', project: 'app', title: 'One', latestAt: Date.now(), open: false }
  let fail = false
  const { get, calls, settle, pluginEvents } = await mountPanel(undefined, undefined, ({ query, offset }) => {
    if (fail) throw new Error('boom')
    return { workspace, choices: [session], previousOffset: offset > 0 ? 0 : null, nextOffset: query.trim() && offset === 0 ? 12 : null }
  })
  get('session-choose').listeners.click()
  await settle()
  get('session-search').value = 'one'
  get('session-search').listeners.input()
  await new Promise((resolve) => setTimeout(resolve, 180))
  await settle()
  get('session-next').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { query: 'one', offset: 12 } })
  fail = true
  const count = calls.length
  await pluginEvents['usage.focus']({ workspaceId: 'other' })
  await settle()
  assert.equal(calls.length, count + 1)
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { query: 'one', offset: 0 } })
  assert.equal(get('session-path').innerHTML, '')
  assert.match(get('session-picker-status').textContent, /Could not load session usage/)
})

test('picker lists only the focused workspace sessions directly, searches within it, and safely renders titles', async () => {
  const session = { key: 'session-key', id: 'ses_123', provider: 'opencode', project: 'Console UI', model: 'gpt-5.4', host: 'ssh:devbox', latestAt: Date.now(), title: '<Refactor>', open: true }
  const workspace = { name: 'main', project: 'Console UI', hostLabel: 'devbox', remote: true, remoteAuthorized: true }
  let composition = { injected: 10_000, instructionFiles: 3_000, toolCatalog: 2_000, messages: 15_000, replies: 2_000, tools: 30_000, compaction: 1_000 }
  const { get, click, calls, settle, pluginEvents } = await mountPanel(undefined, undefined, ({ query, selected }) => {
    if (selected) return {
      selected: {
        ...session, input: 300, output: 200, cacheRead: 1000, total: 1500, costUsd: 0.12,
        firstAt: session.latestAt - 300_000, records: 2,
        activity: { unit: 'minute', width: 5, buckets: [{ at: session.latestAt - 300_000, total: 1000 }, { at: session.latestAt, total: 500 }] },
        byModel: [{ model: 'opencode/gpt-5.4', provider: 'opencode', total: 1000, costUsd: 0.08 }, { model: 'opencode/gpt-5.3', total: 500, costUsd: 0.04 }],
        performance: { kind: 'generation', sampleCount: 2, first: { value: 650, samples: 2 }, speed: { value: 125, samples: 1 }, duration: null },
        context: {
          latest: { tokens: 68_000, limit: 200_000 }, composition, compactions: 1,
          turns: [{ number: 1, first: 51_000, peak: 84_000, compactions: 1 }, { number: 2, first: 68_000, peak: 68_000, compactions: 0 }],
        },
      },
    }
    return { workspace, choices: [session], previousOffset: null, nextOffset: null }
  })
  assert.equal(get('global-panel').hidden, true, 'session view is the default')
  get('session-choose').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { query: '', offset: 0 } })
  assert.match(get('session-results').innerHTML, /&lt;Refactor&gt;/)
  assert.match(get('session-results').innerHTML, /Open now/)
  assert.match(get('session-results').innerHTML, /OpenCode/)
  assert.doesNotMatch(get('session-results').innerHTML, /ses_123|gpt-5\.4/)
  assert.match(get('session-path').innerHTML, /Current workspace[\s\S]*devbox[\s\S]*Console UI[\s\S]*main/)
  assert.equal(get('session-remote-hint').hidden, true, 'an authorized remote workspace needs no setup hint')
  get('session-search').value = 'ref'
  get('session-search').listeners.input()
  await new Promise((resolve) => setTimeout(resolve, 180))
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { query: 'ref', offset: 0 } })
  assert.match(get('session-results').innerHTML, /&lt;Refactor&gt;/)
  assert.match(get('session-path').innerHTML, /devbox/)
  click('session-results', { sessionKey: session.key })
  await settle()
  assert.equal(get('session-picker').open, false)
  assert.equal(get('session-title').textContent, '<Refactor>')
  assert.match(get('session-context').innerHTML, /OpenCode.*Console UI/)
  assert.doesNotMatch(get('session-context').innerHTML, /devbox|ses_123|gpt-5\.4/)
  assert.match(get('session-primary').innerHTML, /<dt>Total tokens<\/dt>[\s\S]*1\.5k[\s\S]*<dt>Est\. cost<\/dt>/)
  assert.match(get('session-secondary').innerHTML, /<dt>Input<\/dt><dd title="300">300<\/dd>[\s\S]*<dt>Output<\/dt><dd title="200">200<\/dd>[\s\S]*<dt>Cache read<\/dt><dd title="1,000">1k<\/dd>/)
  assert.doesNotMatch(get('session-secondary').innerHTML, /Cache write|session-token-toggle/)
  assert.match(get('session-summary').innerHTML, /<dt>Latest<\/dt><dd>500<\/dd>/)
  assert.match(get('session-summary').innerHTML, /id="session-models" open><summary[^>]*>Model usage ranking<\/summary>/)
  assert.match(get('session-summary').innerHTML, /<ol class="session-models">.*opencode\/gpt-5\.4<span class="session-model-provider">opencode<\/span>.*opencode\/gpt-5\.3.*<\/ol>/)
  assert.match(get('session-summary').innerHTML, /650 ms/)
  assert.match(get('session-summary').innerHTML, /125 tok\/s/)
  assert.deepEqual(get('session-summary').innerHTML.match(/\d+ samples/g), ['2 samples'])
  assert.match(get('session-summary').innerHTML, /Latest recorded request[\s\S]*68k[\s\S]*200k[\s\S]*34%/)
  assert.match(get('session-summary').innerHTML, /id="session-context-toggle">[\s\S]*?class="session-context-current" title="Current context: 68,000 Tokens">68k Tokens<\/span>[\s\S]*?<\/summary>/)
  assert.match(get('session-summary').innerHTML, /Current context composition[\s\S]*Estimated[\s\S]*<svg[\s\S]*Usage by turn/)
  assert.match(get('session-summary').innerHTML, /data-tip="[^"]*Tool results[^"]*30000[^"]*44\.1%/)
  assert.match(get('session-summary').innerHTML, /Instruction files<\/span>[\s\S]*User messages<\/span>[\s\S]*Assistant messages<\/span>[\s\S]*Tool catalog<\/span>/)
  assert.match(get('session-summary').innerHTML, /data-tip="[^"]*Unattributed[^"]*5000[^"]*7\.4%[^"]*records cannot identify[^"]*"[^>]*stroke="var\(--muted\)"/)
  assert.doesNotMatch(get('session-summary').innerHTML, /Unattributed<\/span>/)
  assert.match(get('session-summary').innerHTML, /Attributed 92\.6% · 5k tokens unattributed/)
  assert.doesNotMatch(get('session-summary').innerHTML, /First request/)
  const turns = get('session-context-turns')
  turns.open = true
  get('session-summary').listeners.toggle({ target: turns })
  assert.match(turns.lastElementChild.innerHTML, /First request[\s\S]*Turn 2[\s\S]*Turn 1[\s\S]*Compacted[\s\S]*51k[\s\S]*84k/)
  for (const id of ['session-context-section', 'session-performance-section', 'session-activity-section']) {
    assert.match(get('session-summary').innerHTML, new RegExp(`<details[^>]+id="${id}" open`))
    get(id).open = false
  }
  click('dashboard-mode', { dashboardMode: 'global' })
  assert.equal(get('session-panel').hidden, true)
  assert.equal(get('global-panel').hidden, false)
  click('ranges', { range: '1d' })
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.report', input: { range: '1d', includeCache: true } })
  assert.match(get('session-primary').innerHTML, /1\.5k/)
  composition = null
  await pluginEvents['usage.changed']()
  click('dashboard-mode', { dashboardMode: 'session' })
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.sessions', input: { selected: session.key } })
  assert.equal(get('session-panel').hidden, false)
  assert.equal(get('global-panel').hidden, true)
  for (const id of ['session-context-section', 'session-performance-section', 'session-activity-section']) {
    assert.doesNotMatch(get('session-summary').innerHTML, new RegExp(`id="${id}" open`), 'session sections retain their collapsed state after data updates')
  }
  assert.doesNotMatch(get('session-summary').innerHTML, /session-context-ring|Usage by turn|650 ms|session-activity-bars/)
  const context = get('session-context-section')
  context.open = true
  get('session-summary').listeners.toggle({ target: context })
  assert.match(context.lastElementChild.innerHTML, /The available records do not break down this request\.[\s\S]*Usage by turn/)
})

test('switching to a remote session shows a spinner and host-specific loading hint', async () => {
  const key = JSON.stringify(['codex', 'ssh:H20', 'ses_remote'])
  let finish
  const { get, settle } = await mountPanel(undefined, undefined, ({ selected }) => {
    if (selected) return new Promise((resolve) => { finish = resolve })
    return { machines: [] }
  }, key)
  await settle()
  assert.equal(get('session-loading').hidden, false)
  assert.match(get('session-loading-text').textContent, /Loading session details from H20…/)
  assert.equal(get('session-status').hidden, true)
  assert.equal(get('session-title').textContent, 'Selected session')
  finish({ selected: {
    key, id: 'ses_remote', provider: 'codex', host: 'ssh:H20', project: 'webavatar', title: 'Remote session',
    total: 100, input: 60, output: 20, cacheRead: 20, costUsd: null, byModel: [],
  } })
  await settle()
  await settle()
  assert.equal(get('session-loading').hidden, true)
  assert.equal(get('session-title').textContent, 'Remote session')
  assert.equal(get('session-status').hidden, true)
})

test('custom dates validate before requesting, allow one local day, and presets discard dates', async () => {
  const { calls, get, click, settle } = await mountPanel()
  click('ranges', { range: 'custom' })
  assert.equal(get('start-date').min, '2020-01-01')
  assert.equal(get('end-date').min, '2020-01-01')
  assert.equal(get('custom-range').hidden, false)
  assert.equal(calls.length, 1, 'opening the editor does not query')
  for (const [start, end] of [['0000-01-01', '2026-11-03'], ['2026-02-30', '2026-03-01'], ['2026-11-03', '2026-11-02'], ['', '2026-11-03'], ['2999-01-01', '2999-01-01']]) {
    get('start-date').value = start
    get('end-date').value = end
    get('date-apply').listeners.click()
    await settle()
    assert.equal(calls.length, 1, 'invalid dates do not reach the worker')
    assert.equal(get('date-error').hidden, false)
  }
  get('start-date').value = get('end-date').value = '2026-11-03'
  get('date-apply').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.report', input: { range: 'custom', includeCache: true, startDate: '2026-11-03', endDate: '2026-11-03' } })
  assert.equal(get('date-error').hidden, true)
  assert.match(get('chips').innerHTML, /2026-11-03/)
  assert.match(get('date-hint').textContent, /Inclusive local dates/)
  click('ranges', { range: '30d' })
  await settle()
  assert.deepEqual(calls.at(-1).input, { range: '30d', includeCache: true })
})

test('model checkboxes query multiple or zero models, search options, and All models resets', async () => {
  const { calls, get, settle } = await mountPanel()
  get('models').listeners.change({ target: { dataset: { model: 'gpt-5-codex' }, checked: false } })
  await settle()
  assert.deepEqual(calls.at(-1).input.models, ['claude-opus-5-5'])
  get('models').listeners.change({ target: { dataset: { model: 'gpt-5-codex' }, checked: true } })
  await settle()
  assert.deepEqual(calls.at(-1).input.models, ['claude-opus-5-5', 'gpt-5-codex'])
  get('models').listeners.change({ target: { dataset: { model: 'gpt-5-codex' }, checked: false } })
  await settle()
  get('models').listeners.change({ target: { dataset: { model: 'claude-opus-5-5' }, checked: false } })
  await settle()
  assert.deepEqual(calls.at(-1).input.models, [])
  assert.match(get('chips').innerHTML, /No models selected/)
  get('model-search').listeners.input({ target: { value: 'gpt' } })
  assert.match(get('models').innerHTML, /gpt-5-codex/)
  assert.doesNotMatch(get('models').innerHTML, /claude-opus/)
  get('models-all').listeners.click()
  await settle()
  assert.equal(Object.hasOwn(calls.at(-1).input, 'models'), false)
  assert.equal(get('models-all').attrs['aria-pressed'], 'true')
})

test('cache switch requests consistent totals and token charts, and reset queries the worker', async () => {
  const { calls, get, settle } = await mountPanel()
  get('cache').listeners.change({ target: { checked: false } })
  await settle()
  assert.equal(calls.at(-1).input.includeCache, false)
  assert.match(get('global-primary').innerHTML, /31\.5k/)
  assert.doesNotMatch(get('daily-legend').innerHTML, /Cache read|Cache write/)
  assert.doesNotMatch(get('mix-legend').innerHTML, /Cache read|Cache write/)
  assert.match(get('daily-sub').textContent, /cache tokens left out/)
  get('filters-reset').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1).input, { range: '7d', includeCache: true })
  assert.equal(get('chips').innerHTML, '')
})

test('the Default range setting picks the opening range and the one a cleared custom range returns to', async () => {
  const { calls, get, click, settle } = await mountPanel(undefined, { get: async (key) => (key === 'defaultRange' ? '1d' : undefined) })
  assert.deepEqual(calls, [{ name: 'usage.report', input: { range: '1d', includeCache: true } }])
  click('ranges', { range: 'custom' })
  get('start-date').value = get('end-date').value = '2026-11-03'
  get('date-apply').listeners.click()
  await settle()
  assert.equal(calls.at(-1).input.range, 'custom')
  get('chips').listeners.click({ target: { closest: () => ({ dataset: { clear: 'range' } }) } })
  await settle()
  assert.deepEqual(calls.at(-1).input, { range: '1d', includeCache: true })
})

test('an unknown or unreadable Default range opens on 7d, and a range picked before it is read is kept', async () => {
  for (const settings of [{ get: async () => '1y' }, { get: async () => { throw new Error('settings offline') } }]) {
    const { calls } = await mountPanel(undefined, settings)
    assert.deepEqual(calls, [{ name: 'usage.report', input: { range: '7d', includeCache: true } }])
  }
  let answer
  const { calls, click, settle } = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  assert.equal(calls.length, 0, 'the first report waits for the setting')
  click('ranges', { range: '30d' })
  await settle()
  answer('1d')
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['30d'])
})

test('a background load, a failed pick or a no-op pick before the Default range is read', async () => {
  // The pending initial load already covers usage changes.
  let answer
  let mounted = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  mounted.pluginEvents['usage.changed']()
  await mounted.settle()
  answer('30d')
  await mounted.settle()
  await mounted.settle()
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['30d'])
  // A picked range whose load fails is kept.
  let fail = true
  mounted = await mountPanel((input) => { if (fail) { fail = false; throw new Error('worker down') } return sampleReport(input.range, input.includeCache) }, { get: () => new Promise((resolve) => { answer = resolve }) })
  mounted.click('ranges', { range: '90d' })
  await mounted.settle()
  answer('1d')
  await mounted.settle()
  // The failed 90d is retried on 90d, not replaced by the default.
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['90d', '90d'])
  // Clicking the range already shown counts as a pick.
  mounted = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  mounted.click('ranges', { range: '7d' })
  answer('1d')
  await mounted.settle()
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['7d'])
})

test('a Default range changed while the panel is open is where a cleared custom range goes', async () => {
  let saved = '7d'
  let listener
  const { calls, get, click, settle } = await mountPanel(undefined, { get: async () => saved, onDidChange: (fn) => { listener = fn } })
  saved = '90d'
  listener({ key: 'defaultRange' })
  await settle()
  click('ranges', { range: 'custom' })
  get('start-date').value = get('end-date').value = '2026-11-03'
  get('date-apply').listeners.click()
  await settle()
  get('chips').listeners.click({ target: { closest: () => ({ dataset: { clear: 'range' } }) } })
  await settle()
  assert.deepEqual(calls.at(-1).input, { range: '90d', includeCache: true })
})

test('an older Default range read that answers last does not win over a newer one', async () => {
  const answers = []
  let listener
  const { calls, settle } = await mountPanel(undefined, { get: () => new Promise((resolve) => answers.push(resolve)), onDidChange: (fn) => { listener = fn } })
  listener({ key: 'defaultRange' })
  await settle()
  answers[1]('90d')
  await settle()
  answers[0]('30d')
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['90d'])
})

test('a Default range changed while the first read is out opens on the newer value', async () => {
  const answers = []
  let listener
  const { calls, settle } = await mountPanel(undefined, { get: () => new Promise((resolve) => answers.push(resolve)), onDidChange: (fn) => { listener = fn } })
  listener({ key: 'defaultRange' })
  answers[0]('7d')
  await settle()
  assert.equal(calls.length, 0, 'the panel waits for the newest read')
  answers[1]('90d')
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['90d'])
})

test('a slow Default range read does not hold the first report back', async () => {
  let answer
  const { calls, settle } = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  await new Promise((resolve) => setTimeout(resolve, 1600))
  assert.deepEqual(calls.map((c) => c.input.range), ['7d'])
  answer('30d')
  await settle()
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['7d', '30d'])
})

test('a settings read that throws at once, a stuck first read, or an open Custom picker', async () => {
  // A get that throws synchronously opens on 7d.
  let mounted = await mountPanel(undefined, { get: () => { throw new Error('no settings') } })
  await mounted.settle()
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['7d'])
  // A stuck first read doesn't block a newer answer.
  let listener
  const answers = []
  mounted = await mountPanel(undefined, { get: () => new Promise((resolve) => answers.push(resolve)), onDidChange: (fn) => { listener = fn } })
  listener({ key: 'defaultRange' })
  await mounted.settle()
  answers[1]('90d')
  await mounted.settle()
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['90d'])
  // Opening the Custom picker counts as a pick, so the default doesn't move the range under it.
  let answer
  mounted = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  mounted.click('ranges', { range: 'custom' })
  answer('30d')
  await mounted.settle()
  assert.deepEqual(mounted.calls.map((c) => c.input.range), ['7d'])
  assert.equal(mounted.get('custom-range').hidden, false)
})

test('a valid Default range answer is kept when a newer read fails', async () => {
  const answers = []
  let listener
  const { calls, settle } = await mountPanel(undefined, { get: () => new Promise((resolve, reject) => answers.push({ resolve, reject })), onDidChange: (fn) => { listener = fn } })
  listener({ key: 'defaultRange' })
  await settle()
  answers[0].resolve('30d')
  await settle()
  answers[1].reject(new Error('host did not answer'))
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['30d'])
})

test('a custom range cleared before the Default range is read moves to it once read', async () => {
  let answer
  const { calls, get, click, settle } = await mountPanel(undefined, { get: () => new Promise((resolve) => { answer = resolve }) })
  click('ranges', { range: 'custom' })
  get('start-date').value = get('end-date').value = '2026-11-03'
  get('date-apply').listeners.click()
  await settle()
  get('chips').listeners.click({ target: { closest: () => ({ dataset: { clear: 'range' } }) } })
  await settle()
  answer('30d')
  await settle()
  await settle()
  assert.deepEqual(calls.map((c) => c.input.range), ['custom', '7d', '30d'])
})

test('date and model detail shows exact escaped rows and visible sort choices', async () => {
  const hostile = '<img src=x onerror=alert(1)>'
  const { get, click, settle } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.byDayModel[1].model = hostile
    report.models.push(hostile)
    return report
  })
  assert.doesNotMatch(get('models').innerHTML, /<img/)
  click('bd-mode', { mode: 'day-model' })
  assert.match(get('breakdown').innerHTML, /Cache read/)
  assert.match(get('breakdown').innerHTML, /1,234,567/)
  assert.match(get('breakdown').innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.doesNotMatch(get('breakdown').innerHTML, /<img/)
  const position = (text) => get('breakdown').innerHTML.indexOf(`<td>${text}</td>`)
  assert.ok(position('2026-11-03') < position('2026-11-02'))
  get('rank-sort').listeners.change({ target: { value: 'date-asc' } })
  assert.ok(position('2026-11-02') < position('2026-11-03'))
  get('rank-sort').listeners.change({ target: { value: 'tokens-desc' } })
  assert.ok(position('2026-11-02') < position('2026-11-03'))
  get('rank-sort').listeners.change({ target: { value: 'tokens-asc' } })
  assert.ok(position('2026-11-03') < position('2026-11-02'))
  get('cache').listeners.change({ target: { checked: false } })
  await settle()
  assert.match(get('rank-note').textContent, /Total excludes cache tokens/)
  assert.match(get('breakdown').innerHTML, /1,238,567/)
})

test('history empty state retains controls, source coverage and model options', async () => {
  const { get, click } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.totals.turns = 0
    report.byDayModel = []
    report.sources[0].latestRecordAt = '2026-11-03T10:00:00Z'
    return report
  })
  assert.equal(get('content').hidden, false)
  assert.match(get('status').textContent, /No recorded usage matches/)
  assert.match(get('models').innerHTML, /gpt-5-codex/)
  assert.match(get('sources').innerHTML, /Latest recorded usage/)
  click('bd-mode', { mode: 'day-model' })
  assert.match(get('breakdown').innerHTML, /colspan="9"/)
})


test('source roots have distinct labels, omit undetected agents and retain visible warnings', async () => {
  const first = '/Users/neo/Library/Application Support/orca/codex-accounts/26d99d19-example/home'
  const second = '/Users/neo/Library/Application Support/orca/codex-accounts/77aa1234-example/home'
  const { get } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources = [report.sources[0],
      { kind: 'folder', label: first, path: first, provider: 'codex', source: 'orca', state: 'ok', records: 5, latestRecordAt: '2026-11-03T10:00:00Z' },
      { kind: 'folder', label: second, path: second, provider: 'codex', source: 'orca', state: 'ok', records: 2 },
      { kind: 'folder', label: '/Users/neo/.claude', path: '/Users/neo/.claude', provider: 'claude', source: 'default', state: 'empty', records: 0, message: 'Folder not found' },
      { kind: 'folder', label: '/missing/backup', path: '/missing/backup', provider: 'claude', source: 'extra', state: 'warning', records: 0, message: 'Folder not found' },
    ]
    return report
  })
  const html = get('sources').innerHTML
  assert.match(html, /Codex · Orca root · 26d99d19/)
  assert.match(html, /Codex · Orca root · 77aa1234/)
  assert.doesNotMatch(html, /Claude · Default · \.claude/)
  assert.doesNotMatch(html, /class="src empty"/)
  assert.match(html, /<details class="source-selector">/)
  assert.match(html, /data-source-host="local"/)
  assert.match(html, /data-source-agent="codex"/)
  assert.doesNotMatch(html, /data-source-agent="claude"/)
  assert.match(html, /1 machine</)
  assert.match(html, /class="source-attention">1 warning</, 'collapsed sources retain a visible warning indicator')
  assert.match(html, /Source: orca/)
  assert.match(html, /Latest recorded usage/)
  assert.ok(html.includes(first), 'the full root path remains in the tooltip')
  assert.doesNotMatch(html, /<span class="name">\/Users/)
  assert.match(get('notice').textContent, /^Claude · Folder · backup: Folder not found$/)
})


test('default probes do not show absent agents, while disabled detected sources remain usable', async () => {
  const { get } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources = [
      { id: 'local', kind: 'local', label: 'This machine', state: 'ok', agents: ['codex'] },
      { kind: 'folder', provider: 'claude', path: '/missing/claude', source: 'default', state: 'empty', files: 0, records: 0 },
      { kind: 'folder', provider: 'opencode', path: '/missing/opencode', source: 'default', state: 'empty', files: 0, records: 0 },
      { kind: 'folder', provider: 'codex', path: '/local/codex', source: 'default', state: 'off', files: 0, records: 0 },
    ]
    return report
  })
  const html = get('sources').innerHTML
  assert.doesNotMatch(html, /data-source-agent="claude"|data-source-agent="opencode"|\/missing\//)
  assert.match(html, /data-source-agent="codex"/)
  assert.match(html, /data-source-path="\/local\/codex" aria-pressed="false"/)
})

test('an open filters menu stays within the resized viewport and leaves its footer reachable', async () => {
  const { get, viewport, events } = await mountPanel()
  const pop = get('filters-pop')
  pop.hidden = true
  let anchor = { left: 700, top: 180, bottom: 214, width: 100, height: 34 }
  get('filters-btn').getBoundingClientRect = () => anchor
  pop.getBoundingClientRect = () => ({ width: 300, height: 680 })
  viewport.innerWidth = 1000
  viewport.innerHeight = 900
  get('filters-btn').listeners.click()
  const box = () => ({ left: anchor.left + parseFloat(pop.style.left), right: anchor.left + parseFloat(pop.style.left) + 300 })
  assert.ok(box().left >= 8 && box().right <= 992, 'opening clamps the menu to the viewport')
  viewport.innerWidth = 380
  viewport.innerHeight = 600
  anchor = { ...anchor, left: 145, top: 250, bottom: 284 }
  events.resize()
  assert.ok(box().left >= 8 && box().right <= 372, 'resizing repositions an already open menu immediately')
  assert.ok(parseFloat(pop.style.maxHeight) <= 600 - anchor.bottom - 6, 'the menu scroll area accounts for its distance from the top')
  assert.equal(pop.style.bottom, 'auto')
  // A short window leaves more room above the anchor; the same scroll area keeps Done reachable.
  viewport.innerHeight = 340
  events.resize()
  assert.equal(pop.style.top, 'auto')
  assert.equal(pop.style.bottom, 'calc(100% + 6px)')
  assert.ok(parseFloat(pop.style.maxHeight) <= anchor.top - 6)
  assert.equal(pop.hidden, false)
  get('filters-done').listeners.click()
  assert.equal(pop.hidden, true)
})

test('clicking a provider or machine in Composition & sources toggles its filter', async () => {
  const { calls, get, settle } = await mountPanel()
  get('ov-providers').listeners.click({ target: { closest: () => ({ dataset: { filterProvider: 'claude' } }) } })
  await settle()
  assert.deepEqual(calls.at(-1).input.providers, ['claude'])
  assert.match(get('chips').innerHTML, /Claude Code/)
  get('ov-providers').listeners.click({ target: { closest: () => ({ dataset: { filterProvider: 'claude' } }) } })
  await settle()
  assert.equal(Object.hasOwn(calls.at(-1).input, 'providers'), false)
  get('ov-hosts').listeners.click({ target: { closest: () => ({ dataset: { filterHost: 'ssh:devbox' } }) } })
  await settle()
  assert.deepEqual(calls.at(-1).input.hosts, ['ssh:devbox'])
})

test('a folder pill is a toggle: clicking it asks the worker to turn the folder off or on, then reloads', async () => {
  let off = false
  const { calls, get, settle } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources = [report.sources[0],
      { kind: 'folder', label: '/Users/neo/.codex', path: '/Users/neo/.codex', provider: 'codex', source: 'default', state: off ? 'off' : 'ok', records: off ? 0 : 3 },
    ]
    return report
  })
  assert.match(get('sources').innerHTML, /<button type="button" class="src ok" data-source-path="\/Users\/neo\/\.codex" aria-pressed="true"/)
  assert.doesNotMatch(get('sources').innerHTML, /<button[^>]*data-source-path[^>]*>[^]*This machine/, 'the machine pill is not a toggle')
  const button = { disabled: false, dataset: { sourcePath: '/Users/neo/.codex' }, getAttribute: () => 'true' }
  off = true
  get('sources').listeners.click({ target: { closest: () => button } })
  await settle()
  const toggle = calls.find((c) => c.name === 'sources.toggle')
  assert.deepEqual(toggle.input, { path: '/Users/neo/.codex', enabled: false })
  assert.equal(calls.at(-1).name, 'usage.report', 'the report reloads after the toggle')
  assert.match(get('sources').innerHTML, /class="src off"[^>]*aria-pressed="false"/)
  assert.match(get('sources').innerHTML, /turned off/)
  assert.match(get('sources').innerHTML, /1 folder · 1 off/)
})

test('combined daily chart legend toggles tokens or cost and retains at least one series', async () => {
  const { get, click, calls } = await mountPanel()
  const toggle = (trendVisible) => get('daily-toggles').listeners.click({ target: { closest: () => ({ dataset: { trendVisible } }) } })
  assert.match(get('daily-toggles').innerHTML, /class="metric-switch"/)
  assert.match(get('daily-toggles').innerHTML, /metric-area-icon/)
  assert.match(get('daily-toggles').innerHTML, /metric-curve-icon/)
  assert.doesNotMatch(get('daily-legend').innerHTML, /data-trend-visible=/)
  toggle('cost')
  assert.doesNotMatch(get('daily').innerHTML, /class="cost-line"/)
  assert.match(get('daily').innerHTML, /class="token-area"/)
  toggle('tokens')
  assert.match(get('daily').innerHTML, /class="token-area"/, 'the final visible metric cannot be hidden')
  toggle('cost')
  toggle('tokens')
  assert.doesNotMatch(get('daily').innerHTML, /class="token-area"/)
  assert.match(get('daily').innerHTML, /class="cost-line"/)
  click('trend-mode', { trendMode: 'calendar' })
  assert.equal(get('ranking-list-wrap').writes, 1)
  const draws = get('daily').writes
  click('bd-mode', { mode: 'project' })
  assert.equal(get('daily').writes, draws)
  assert.equal(get('donut').writes, 1)
  assert.equal(get('global-primary').writes, 1)
  assert.equal(calls.length, 1)
})

test('source hierarchy keeps agents inside their machine rather than alongside machines', async () => {
  const { get } = await mountPanel((input) => {
    const report = sampleReport(input.range, input.includeCache)
    report.sources = [
      { id: 'local', kind: 'local', label: 'This machine', state: 'ok', agents: ['codex'] },
      { kind: 'folder', host: 'local', provider: 'codex', path: '/local/codex', state: 'ok' },
      { id: 'ssh:devbox', kind: 'ssh', label: 'devbox', state: 'ok', agents: ['claude', 'opencode'] },
    ]
    return report
  })
  const html = get('sources').innerHTML
  const [local, remote] = html.split('data-source-host="local"')[1].split('data-source-host="ssh:devbox"')
  assert.match(local, /data-source-agent="codex"/)
  assert.doesNotMatch(local, /data-source-agent="claude"|data-source-agent="opencode"/)
  assert.match(remote, /data-source-agent="claude"/)
  assert.match(remote, /data-source-agent="opencode"/)
  assert.doesNotMatch(remote, /data-source-path="\/local\/codex"/)
  assert.match(html, /2 machines</)
})

test('the projects view follows the focused Orca project and shows each workspace', async () => {
  let focusId = 'p2'
  const focus = (id) => id === 'p1'
    ? { workspaceId: 'w1', branch: 'main', displayName: 'main', projectId: 'p1', path: '/work/a' }
    : { workspaceId: 'w3', branch: null, displayName: 'site', projectId: 'p2', path: '/work/site' }
  const { calls, get, click, settle, pluginEvents } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => {
    const report = sampleProjects()
    report.focused = focus(focusId)
    return report
  })
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.projects', input: { range: '30d', includeCache: true } })
  assert.equal(get('usage-toolbar').hidden, true, 'global filters stay on Global')
  assert.equal(get('projects-toolbar').hidden, false, 'Projects has its own date range')
  assert.equal(get('project-title').textContent, 'site', 'the focused workspace project opens')
  assert.equal(get('project-follow').hidden, false)
  assert.match(get('project-follow').textContent, /Following/)
  assert.match(get('project-primary').innerHTML, /200k/)
  assert.match(get('project-secondary').innerHTML, /1 \/ 4/)
  assert.match(get('project-workspaces').innerHTML, /site/)
  assert.doesNotMatch(get('project-workspaces').innerHTML, /feat-x/)

  focusId = 'p1'
  await pluginEvents['usage.focus']()
  await settle()
  assert.equal(calls.at(-1).name, 'usage.projects', 'a focus change reloads the project')
  assert.equal(get('project-title').textContent, 'orca-usage-meter')
  assert.match(get('project-workspaces').innerHTML, /feat-x/)
  assert.match(get('project-workspaces').innerHTML, /Archived/)
  assert.match(get('project-models').innerHTML, /claude-opus-5-5/)

  click('project-ranges', { range: '7d' })
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.projects', input: { range: '7d', includeCache: true } })
  assert.equal(get('project-title').textContent, 'orca-usage-meter', 'the range keeps the focused project')

  const projects = calls.filter((call) => call.name === 'usage.projects').length
  const beforeGlobal = calls.length
  click('dashboard-mode', { dashboardMode: 'global' })
  await settle()
  assert.equal(get('usage-toolbar').hidden, false, 'Global keeps its filters')
  assert.equal(calls.length, beforeGlobal, 'the fresh global report needs no request')
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(calls.filter((call) => call.name === 'usage.projects').length, projects, 'a fresh project page needs no request')

  get('refresh').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1), { name: 'usage.projects', input: { range: '7d', includeCache: true, refresh: true } })
})

test('the projects view hides an unauthorized focused remote project and asks for SSH authorization', async () => {
  let authorized = false
  let remoteFocused = true
  let missingFocus = false
  let remoteHasUsage = false
  let listener
  const makeProjects = () => {
    const report = sampleProjects()
    report.remoteAuthorized = authorized
    if (missingFocus) {
      report.focused = { workspaceId: 'missing', branch: 'main', displayName: 'main', projectId: null, projectName: null, path: null, hostId: null, hostLabel: null, remote: null, matched: false, remoteHasUsage: null }
    } else if (remoteFocused) {
      report.focused = { workspaceId: 'w-remote', branch: 'main', displayName: 'main', projectId: 'p-remote', projectName: 'webavatar', path: '/remote/webavatar', hostId: 'ssh:ssh-h20', hostLabel: null, remote: true, matched: true, remoteHasUsage }
      if (authorized) {
        const base = report.projects[0]
        report.projects.unshift({
          ...base, id: 'p-remote', name: 'webavatar', hostId: 'ssh:ssh-h20',
          workspaces: [{ ...base.workspaces[0], id: 'w-remote', path: '/remote/webavatar', hostId: 'ssh:ssh-h20' }],
        })
      }
    } else {
      report.focused = { workspaceId: 'w3', branch: null, displayName: 'site', projectId: 'p2', projectName: 'site', path: '/work/site', hostId: 'local', hostLabel: null, remote: false, matched: true, remoteHasUsage: null }
    }
    return report
  }
  const { get, click, settle, pluginEvents } = await mountPanel(undefined, { onDidChange: (fn) => { listener = fn } }, undefined, undefined, undefined, makeProjects)
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('projects-status').hidden, false)
  assert.match(get('projects-status').textContent, /webavatar/)
  assert.match(get('projects-status').textContent, /Settings → Plugins → Usage Meter → SSH hosts/)
  assert.equal(get('projects-body').hidden, true, 'the local project is not shown while an unauthorized remote workspace is focused')
  assert.equal(get('project-primary').writes, 0)

  authorized = true
  listener({ key: 'sshHosts' })
  await settle()
  assert.equal(get('projects-status').hidden, true)
  assert.equal(get('projects-body').hidden, false)
  assert.equal(get('project-title').textContent, 'webavatar')
  assert.equal(get('projects-note').hidden, false)
  assert.match(get('projects-note').textContent, /No SSH usage found for this remote project/)
  assert.match(get('projects-note').textContent, /SSH hosts/)

  remoteHasUsage = true
  await pluginEvents['usage.focus']()
  await settle()
  assert.equal(get('projects-note').hidden, true, 'scanned remote usage removes the gentle reminder')

  remoteFocused = false
  await pluginEvents['usage.focus']()
  await settle()
  assert.equal(get('project-title').textContent, 'site')

  missingFocus = true
  await pluginEvents['usage.focus']()
  await settle()
  assert.equal(get('projects-status').hidden, false)
  assert.match(get('projects-status').textContent, /not available in the workspace list/)
  assert.equal(get('projects-body').hidden, true, 'an unmatched focus never falls back to the local project')
})

test('the settings dialog shows Chinese first with a smaller shaded English block and saves changed keys', async () => {
  const saved = []
  const settings = {
    async get(key) {
      if (key === undefined) return { extraClaudeFolders: '', extraCodexFolders: '', sshHosts: 'H20', disabledFolders: '', defaultRange: '7d' }
      return undefined
    },
    async set(key, value) { saved.push([key, value]) },
    onDidChange() {},
  }
  const { get, settle } = await mountPanel(undefined, settings)
  get('settings-btn').listeners.click()
  await settle()
  assert.equal(get('settings-dlg').open, true)
  assert.equal(get('setting-sshHosts').value, 'H20')
  assert.equal(get('setting-defaultRange').value, '7d')
  const html = readFileSync(new URL('../src/panel/panel.html', import.meta.url), 'utf8')
  assert.match(html, /<span class="setting-title"><span class="setting-zh">SSH 主机<\/span><span class="setting-en" lang="en">SSH hosts<\/span><\/span>/, 'English title stays inline after the Chinese title')
  assert.match(html, /class="setting-tip" data-tip-key="settings.tip.sshHosts"/, 'each setting title has a tips button')
  assert.match(html, /<dialog id="settings-dlg"[\s\S]*<div id="settings-tip" class="tip settings-tip" role="tooltip" hidden><\/div>\s*<\/dialog>/, 'the tip bubble lives inside the modal dialog so it paints in the top layer')
  assert.match(html, /<p class="setting-desc-zh"[^>]*>[^<]*SSH 主机[^<]*<\/p>\s*<p class="setting-desc-en"[^>]*lang="en">/)
  const css = readFileSync(new URL('../src/panel/panel.css', import.meta.url), 'utf8')
  assert.match(css, /\.setting-en \{[^}]*display: inline-block[^}]*font-size: 10\.5px/s)
  assert.match(css, /\.setting-desc-en \{[^}]*display: block[^}]*font-size: 10\.5px[^}]*background:/s)
  get('setting-sshHosts').value = 'H20\naliyun'
  get('setting-defaultRange').value = '30d'
  get('settings-save').listeners.click()
  await settle()
  assert.deepEqual(saved, [['sshHosts', 'H20\naliyun'], ['defaultRange', '30d']])
  assert.equal(get('settings-dlg').open, false)
})

test('the project range refreshes the cards, daily average and active-day summary', async () => {
  const make = (input) => {
    const report = sampleProjects(input.range)
    const project = report.projects.find((entry) => entry.id === 'p2')
    if (input.range === '7d') {
      project.total = 100_000
      project.daily = project.daily.map((day) => ({ ...day, total: day.total / 2 }))
      report.totals = { ...report.totals, total: 100_000 }
    } else if (input.range === '30d') {
      const earlier = Array.from({ length: 23 }, (_, i) => ({ day: `2026-10-${String(i + 5).padStart(2, '0')}`, total: 0, costUsd: 0 }))
      project.daily = [...earlier, ...project.daily]
      report.startDate = earlier[0].day
    }
    return report
  }
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, make)
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.match(get('project-primary').innerHTML, /200k/)
  assert.match(get('project-primary').innerHTML, /day/)
  const thirtyDayMeta = get('project-trend-meta').textContent
  click('project-ranges', { range: '7d' })
  await settle()
  assert.match(get('project-primary').innerHTML, /100k/)
  assert.match(get('project-primary').innerHTML, /day/)
  assert.notEqual(get('project-trend-meta').textContent, thirtyDayMeta)
  click('project-ranges', { range: '30d' })
  await settle()
  assert.match(get('project-primary').innerHTML, /200k/)
})

test('the project workspace filter scopes the cards and keeps the workspace list available', async () => {
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => {
    const report = sampleProjects()
    report.focused = { workspaceId: 'w1', branch: 'main', displayName: 'main', projectId: 'p1', path: '/work/a' }
    return report
  })
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('project-workspace-filter').hidden, false)
  assert.match(get('project-workspace').innerHTML, /All workspaces/)
  assert.match(get('project-primary').innerHTML, /800k/)
  assert.match(get('project-meta').innerHTML, /2 workspaces/)

  get('project-workspace').value = 'w1'
  get('project-workspace').listeners.change({ target: { value: 'w1' } })
  await settle()
  assert.match(get('project-primary').innerHTML, /500k/)
  assert.match(get('project-secondary').innerHTML, /1 \/ 8/)
  assert.match(get('project-meta').innerHTML, /main/)
  assert.match(get('project-workspaces').innerHTML, /is-selected/)
  assert.match(get('project-models').innerHTML, /claude-opus-5-5/)

  get('project-workspaces').listeners.click({ target: { closest: () => ({ dataset: { workspaceId: 'w2' } }) } })
  await settle()
  assert.match(get('project-primary').innerHTML, /300k/)
  assert.match(get('project-meta').innerHTML, /feat-x/)
  get('project-workspaces').listeners.click({ target: { closest: () => ({ dataset: { workspaceId: 'w2' } }) } })
  await settle()
  assert.match(get('project-primary').innerHTML, /800k/, 'clicking the selected workspace returns to all')

  get('project-workspace').value = 'all'
  get('project-workspace').listeners.change({ target: { value: 'all' } })
  await settle()
  assert.match(get('project-primary').innerHTML, /800k/)
  assert.doesNotMatch(get('project-workspaces').innerHTML, /is-selected/)
})

test('the workspace filter still exposes a project with one workspace', async () => {
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => sampleProjects())
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('project-workspace-filter').hidden, false)
  assert.match(get('project-workspace').innerHTML, /All workspaces/)
  assert.match(get('project-workspace').innerHTML, /site/)
  get('project-workspace').value = 'w3'
  get('project-workspace').listeners.change({ target: { value: 'w3' } })
  await settle()
  assert.match(get('project-primary').innerHTML, /200k/)
  assert.match(get('project-meta').innerHTML, /site/)
})

test('long workspace names truncate with an ellipsis and expose the full name on hover', async () => {
  const longName = 'feature/very-long-workspace-name-<check>-without-wrapping'
  const data = sampleProjects()
  data.projects[1].workspaces[0].name = longName
  data.focused = { ...data.focused, workspaceId: 'w3', projectId: 'p2', path: '/w/site' }
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => data)
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  const html = get('project-workspaces').innerHTML
  assert.match(html, /class="project-ws-name"[^>]*title="feature\/very-long-workspace-name-&lt;check&gt;-without-wrapping"/)
  assert.match(html, /aria-label="Filter by feature\/very-long-workspace-name-&lt;check&gt;-without-wrapping"/)
  const built = readFileSync(`${root}panel/index.html`, 'utf8')
  assert.match(built, /\.project-ws-name\s*\{[^}]*overflow:\s*hidden;[^}]*white-space:\s*nowrap;[^}]*text-overflow:\s*ellipsis;/)
  assert.match(built, /\.project-ws-table td:first-child\s*\{[^}]*max-width:\s*220px;/)
  assert.doesNotMatch(built, /\.project-ws-tokens\s*\{[^}]*display:\s*flex/)
  assert.match(built, /\.project-ws-table td\s*\{[^}]*vertical-align:\s*middle;/)
  assert.match(built, /\.project-ws-tokens-inner\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;/)
  assert.match(built, /\.project-ws-tokens-val\s*\{[^}]*min-width:\s*7ch;[^}]*text-align:\s*right;/)
})

test('footnote and settings expose allowlisted GitHub and issue links via shell.openExternal with fallback', async () => {
  const html = readFileSync(new URL('../panel/index.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /href="https?:/, 'panel uses shell.openExternal instead of direct external anchors')
  assert.doesNotMatch(html, /window\.open\(/, 'panel never calls window.open')
  assert.match(html, /Local &amp; configured SSH records only; no usage data is uploaded\./)
  assert.match(html, /仅读取本地与已配置的 SSH 记录，不上传任何用量数据/)
  assert.match(html, /class="settings-links"[\s\S]*data-open-url="https:\/\/github\.com\/WangDF-X\/orca-usage-meter"[\s\S]*data-open-url="https:\/\/github\.com\/WangDF-X\/orca-usage-meter\/issues\/new"/)

  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const { els, document } = fakeDom()
  const hostCalls = []
  const copied = []
  let openMode = 'ok'
  const orca = {
    plugin: { request: async () => null, on() {} },
    on() {},
    host: {
      call: async (method, params) => {
        hostCalls.push([method, params])
        if (openMode === 'cancel') return { opened: false }
        if (openMode === 'throw') throw new Error('denied')
        return { opened: true }
      },
    },
  }
  const docListeners = {}
  const origAdd = document.addEventListener?.bind(document)
  document.addEventListener = (name, fn) => {
    docListeners[name] = fn
    origAdd?.(name, fn)
  }
  const navigator = { clipboard: { writeText: async (text) => { copied.push(text) } } }
  vm.runInContext(script, vm.createContext({ document, orca, navigator, window: {}, console, Date, Intl, JSON, Math, setTimeout, clearTimeout }))
  const clickUrl = (url) => docListeners.click({ target: { closest: (sel) => sel.includes('data-open-url') ? { dataset: { openUrl: url } } : null } })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  document.getElementById('external-link-status').hidden = true

  // Non-allowlisted URL is ignored completely.
  clickUrl('https://evil.example/phish')
  await settle()
  assert.deepEqual(JSON.parse(JSON.stringify(hostCalls)), [])

  // Allowlisted URL delegates to shell.openExternal.
  const repoUrl = 'https://github.com/WangDF-X/orca-usage-meter'
  clickUrl(repoUrl)
  await settle()
  assert.deepEqual(JSON.parse(JSON.stringify(hostCalls)), [['shell.openExternal', { url: repoUrl }]])
  assert.equal(els.get('external-link-status').hidden, true)

  // Cancelling consent does not nag or copy.
  openMode = 'cancel'
  clickUrl(repoUrl)
  await settle()
  assert.deepEqual(copied, [])
  assert.equal(els.get('external-link-status').hidden, true)

  // Rejection falls back to copying the URL and showing a status message.
  openMode = 'throw'
  const issueUrl = 'https://github.com/WangDF-X/orca-usage-meter/issues/new'
  clickUrl(issueUrl)
  await settle()
  assert.deepEqual(copied, [issueUrl])
  assert.equal(els.get('external-link-status').hidden, false)
  assert.match(els.get('external-link-status').textContent, /issues\/new/)
})

test('error states reveal a contextual report-issue button and hide it on success', async () => {
  let failPicker = false
  const { get, click, settle } = await mountPanel(
    async () => { throw new Error('global boom') },
    undefined,
    async ({ query }) => {
      if (query === undefined) throw new Error('session boom')
      if (failPicker) throw new Error('picker boom')
      return { workspace: { name: 'main', project: 'app', hostLabel: null, remote: false, remoteAuthorized: false }, choices: [], previousOffset: null, nextOffset: null }
    },
    'saved-key',
    undefined,
    async () => { throw new Error('projects boom') },
  )
  await settle()
  assert.equal(get('session-error-action').hidden, false)
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('projects-error-action').hidden, false)
  click('dashboard-mode', { dashboardMode: 'global' })
  await settle()
  assert.equal(get('global-error-action').hidden, false)
  get('session-choose').listeners.click()
  await settle()
  assert.equal(get('session-picker-error-action').hidden, true)
  failPicker = true
  get('session-choose').listeners.click()
  await settle()
  assert.equal(get('session-picker-error-action').hidden, false)
})


test('the project page shows an hourly token distribution for a one-day range', async () => {
  const hourly = new Array(24).fill(0);
  hourly[9] = 120_000;
  hourly[14] = 200_000;
  hourly[18] = 50_000;
  const workspaceHourly = new Array(24).fill(0);
  workspaceHourly[5] = 50_000;
  workspaceHourly[13] = 200_000;
  const { calls, get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, (input) => {
    const report = sampleProjects(input.range);
    if (input.range === '1d') {
      report.startDate = '2026-11-03';
      report.endDate = '2026-11-03';
      for (const project of report.projects) {
        project.hourly = hourly.slice();
        for (const workspace of project.workspaces) workspace.hourly = workspaceHourly.slice();
      }
    }
    return report;
  });
  click('dashboard-mode', { dashboardMode: 'projects' });
  await settle();
  assert.equal(get('project-trend-title').textContent, 'Daily tokens');
  assert.match(get('project-trend').innerHTML, /<svg/);
  click('project-ranges', { range: '1d' });
  await settle();
  assert.deepEqual(calls.at(-1), { name: 'usage.projects', input: { range: '1d', includeCache: true } });
  assert.equal(get('project-trend-title').textContent, 'Today tokens by hour');
  assert.match(get('project-trend-meta').textContent, /Nov 3 · 3 active hours/);
  const html = get('project-trend').innerHTML;
  assert.match(html, /class="session-activity-bars project-activity-bars"/);
  assert.match(html, /--bars:24/);
  assert.match(html, /09:00–10:00 · 120,000 tokens/);
  assert.match(html, /14:00–15:00 · 200,000 tokens/);
  assert.match(html, /style="--height:60\.0%"/);
  assert.match(html, /class="recent" style="--height:25\.0%"/);
  assert.match(html, /<dt>Latest<\/dt><dd>50k<\/dd>/);
  assert.match(html, /<dt>Peak<\/dt><dd>200k<\/dd>/);
  get('project-workspace').value = 'w3';
  get('project-workspace').listeners.change({ target: { value: 'w3' } });
  await settle();
  assert.match(get('project-trend-meta').textContent, /Nov 3 · 2 active hours/);
  assert.match(get('project-trend').innerHTML, /05:00–06:00 · 50,000 tokens/);
  click('project-ranges', { range: '30d' });
  await settle();
  assert.equal(get('project-trend-title').textContent, 'Daily tokens');
  assert.match(get('project-trend').innerHTML, /<svg/);
});

test('the project page requests a custom date range and keeps the range controls open', async () => {
  const { calls, get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => sampleProjects())
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  click('project-ranges', { range: 'custom' })
  await settle()
  assert.equal(get('project-custom-range').hidden, false)
  get('project-start-date').value = '2026-10-28'
  get('project-end-date').value = '2026-11-03'
  get('project-date-apply').listeners.click()
  await settle()
  assert.deepEqual(calls.at(-1), {
    name: 'usage.projects',
    input: { range: 'custom', includeCache: true, startDate: '2026-10-28', endDate: '2026-11-03' },
  })
  assert.equal(get('project-custom-range').hidden, false, 'the applied custom range stays visible')
})

test('the project page keeps the focused project visible when the range has no usage', async () => {
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => {
    const report = sampleProjects()
    report.totals = { ...report.totals, total: 0, turns: 0, sessions: 0 }
    report.projects = report.projects.map((project) => ({
      ...project,
      total: 0, turns: 0, sessions: 0, models: [],
      daily: project.daily.map((day) => ({ ...day, total: 0, costUsd: 0 })),
    }))
    return report
  })
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('projects-status').hidden, true)
  assert.equal(get('projects-note').hidden, false)
  assert.match(get('projects-note').textContent, /No usage in this range/)
  assert.equal(get('projects-body').hidden, false, 'the project and its date range remain in place')
  assert.equal(get('project-title').textContent, 'site')
  assert.match(get('project-primary').innerHTML, /0/)
})

test('the projects view shows a load error without dropping the toolbar', async () => {
  const { get, click, settle } = await mountPanel(undefined, undefined, undefined, undefined, undefined, () => { throw new Error('workspace service down') })
  click('dashboard-mode', { dashboardMode: 'projects' })
  await settle()
  assert.equal(get('projects-status').hidden, false)
  assert.match(get('projects-status').textContent, /workspace service down/)
  assert.equal(get('projects-body').hidden, true)
  assert.equal(get('usage-toolbar').hidden, true)
  assert.equal(get('projects-body').hidden, true, 'the project range stays with the project body')
})
