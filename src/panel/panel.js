// Panel controller: asks the worker for a Report and renders it. Knows nothing about transcripts.
import { usageCostTrend, areaTrend, hBars, calendarHeatmap, punchCard, donut, donutShare, segmentBar, providerColor, compact, esc, TOKEN_KEYS, tokenLabel, TOKEN_COLORS, PROVIDER_LABELS } from './charts.mjs'
import { pixelStatsBackground } from './art.mjs'
import { priceLine, syncBody, changedSyncRows } from './prices.js'
import { normalizeQuery, localDay, dayKey, MIN_USAGE_DATE, RANGE_DAYS } from '../core/query.mjs'
import { t, getLocale, toggleLocale, applyI18n } from './i18n.js'

const $ = (id) => document.getElementById(id)
// Both scopes share the page's local sky, never a report's historical timestamp.
const usageSkyHour = new Date().getHours()
const host = globalThis.orca
const state = {
  view: 'session',
  range: '7d', defaultRange: '7d', rangePicked: false, startDate: '', endDate: '',
  models: null, modelSearch: '', provider: 'all', host: 'all', scope: 'all', cache: true,
  trendMode: 'type', ranking: 'model', sort: 'default', report: null, prices: null, sync: null,
  started: false, busy: false, stale: false, needsRender: false, again: null, pricesStale: true, pricesLoading: false,
  projects: null, projectId: null, workspaceId: 'all', projectRange: '30d', projectStartDate: '', projectEndDate: '',
  projectsStarted: false, projectsBusy: false,
  projectsStale: true, projectsAgain: false, projectsRead: 0, reportKey: '', projectsKey: '',
}
const NOTE_KEY = 'usage-insights.prices-note.1.2.0'
const EXTERNAL_URLS = new Set([
  'https://github.com/WangDF-X/orca-usage-meter',
  'https://github.com/WangDF-X/orca-usage-meter/issues/new',
])
const SETTINGS_KEYS = ['extraClaudeFolders', 'extraCodexFolders', 'sshHosts', 'disabledFolders', 'defaultRange']
const SETTING_DEFAULTS = { extraClaudeFolders: '', extraCodexFolders: '', sshHosts: '', disabledFolders: '', defaultRange: '7d' }
const RADIO_GROUPS = ['dashboard-mode', 'ranges', 'project-ranges', 'scope', 'providers', 'hosts', 'trend-mode', 'bd-mode']
const trendVisibility = { tokens: true, cost: true }

function money(n) {
  const v = Number(n) || 0
  return '$' + (v >= 1000 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2))
}
// One decimal, never rounding up to 100.0% unless it is exactly 100%.
function pct1(x) {
  const v = (Number(x) || 0) * 100
  const shown = v >= 100 ? 100 : Math.min(99.9, Math.round(v * 10) / 10)
  return `${shown.toFixed(1)}%`
}
function pct(x) {
  return `${Math.round((Number(x) || 0) * 100)}%`
}
function prettyDay(day) {
  return new Date(day + 'T00:00:00').toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })
}

async function request(name, input) {
  if (host?.plugin?.request) return host.plugin.request(name, input, { timeoutMs: 120000 })
  if (globalThis.__USAGE_PREVIEW__) return globalThis.__USAGE_PREVIEW__(name, input)
  throw new Error(t('err.noOrca'))
}

function filterInput() {
  const dates = state.range === 'custom' ? { startDate: state.startDate, endDate: state.endDate } : {}
  const input = normalizeQuery({ range: state.range, ...dates, includeCache: state.cache, ...(state.models === null ? {} : { models: state.models }) })
  if (state.provider !== 'all') input.providers = [state.provider]
  if (state.host !== 'all') input.hosts = [state.host]
  if (state.scope !== 'all') input.scope = state.scope
  return input
}

// The project page follows one project and only its date range; sources, models and machines are
// global-only filters, and cached tokens always count toward the project's usage.
function projectInput() {
  const dates = state.projectRange === 'custom'
    ? { startDate: state.projectStartDate, endDate: state.projectEndDate }
    : {}
  return normalizeQuery({ range: state.projectRange, ...dates, includeCache: true })
}

function updateBusy() {
  const busy = state.view === 'session' ? sessionPicker.busy : state.view === 'projects' ? state.projectsBusy : state.busy
  $('refresh').classList.toggle('spin', busy)
  $('refresh').disabled = busy
  $('app').setAttribute('aria-busy', String(busy))
}

function showGlobal() {
  if (state.pricesStale) loadPrices()
  else renderPrices()
  const fresh = state.report && state.reportKey === JSON.stringify(filterInput())
  if (!state.started) {
    state.started = true
    firstLoad()
  } else if (state.stale || !fresh) {
    load()
  } else if (state.needsRender) {
    render()
  } else {
    resizeTrend()
  }
}

async function load(kind = 'usage.report') {
  if (state.view === 'projects') return loadProjects(kind === 'usage.refresh')
  if (state.view !== 'global') {
    state.stale = true
    return
  }
  if (state.busy) {
    // Collapse rapid filter changes, but never downgrade a forced rescan.
    if (state.again !== 'usage.refresh') state.again = kind
    return
  }
  state.stale = false
  state.busy = true
  updateBusy()
  if (!state.report) {
    $('status').hidden = true
    $('skeleton').hidden = false
  }
  try {
    const input = filterInput()
    state.reportKey = JSON.stringify(input)
    const report = await request(kind, input)
    if (state.again || state.stale) return
    if (!priceRead && report.prices && state.prices && report.prices.version !== state.prices.version) state.pricesStale = true
    state.report = report
    state.needsRender = true
    if (state.view !== 'global') return
    if (state.pricesStale) loadPrices()
    render()
    $('live').textContent = kind === 'usage.refresh' ? t('live.refreshed', { total: compact(state.report.totals.total) }) : ''
  } catch (err) {
    state.stale = true
    if (!state.again && state.view === 'global') showStatus(t('err.loadUsage', { err: err?.message || err }), true)
  } finally {
    state.busy = false
    updateBusy()
    $('skeleton').hidden = true
    if (state.again) {
      const next = state.again
      state.again = null
      load(next)
    }
  }
}

function showStatus(text, isError = false) {
  const el = $('status')
  el.textContent = text
  el.classList.toggle('error', isError)
  el.hidden = false
  const action = $('global-error-action')
  if (action) action.hidden = !isError
  if (isError || !state.report) $('content').hidden = true
}

// Non-default filters, shown as removable chips beside the Filters button and counted on it.
function activeFilters() {
  const out = []
  if (state.scope !== 'all' && state.view !== 'projects') out.push({ key: 'scope', label: t('chip.worktrees') })
  if (state.provider !== 'all') out.push({ key: 'provider', label: PROVIDER_LABELS[state.provider] || state.provider })
  if (state.host !== 'all') out.push({ key: 'host', label: hostLabel(state.host) })
  if (state.range === 'custom') out.push({ key: 'range', label: state.startDate === state.endDate ? state.startDate : `${state.startDate} – ${state.endDate}` })
  if (state.models !== null) out.push({ key: 'models', label: state.models.length ? t('chip.models', { models: state.models.join(', ') }) : t('chip.noModels') })
  if (!state.cache) out.push({ key: 'cache', label: t('chip.noCache') })
  return out
}

function renderChips() {
  const list = activeFilters()
  const x = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  $('chips').innerHTML = list.map((f) => `<button type="button" class="chip" data-clear="${f.key}" aria-label="${esc(t('chip.remove', { label: f.label }))}">${esc(f.label)}${x}</button>`).join('')
  $('filters-count').hidden = !list.length
  $('filters-count').textContent = String(list.length)
  $('filters-btn').setAttribute('aria-label', list.length ? t('filters.activeCount', { count: list.length }) : t('filters.btn'))
}

// Clears one filter (or all). Every filter is part of the worker query, the cache-token option included.
function clearFilter(key) {
  if (key === 'scope' || key === 'all') state.scope = 'all'
  if (key === 'provider' || key === 'all') state.provider = 'all'
  if (key === 'host' || key === 'all') state.host = 'all'
  if (key === 'cache' || key === 'all') state.cache = true
  if (key === 'models' || key === 'all') {
    state.models = null
    state.modelSearch = ''
    $('model-search').value = ''
  }
  if (key === 'range' || (key === 'all' && state.range === 'custom')) {
    state.range = state.defaultRange
    state.rangePicked = false
    $('custom-range').hidden = true
    $('date-error').hidden = true
  }
  load()
}

// The menu sits under its button, moved left to stay on screen, and opens upward when there is more room
// above. It scrolls inside the height it gets. Recomputed on open, render and resize.
function positionMenu() {
  const pop = $('filters-pop')
  if (pop.hidden) return
  const anchor = $('filters-btn').getBoundingClientRect()
  const left = anchor.left || 0
  const viewportWidth = document.documentElement?.clientWidth || window.innerWidth
  const viewportHeight = document.documentElement?.clientHeight || window.innerHeight
  const width = pop.getBoundingClientRect().width
  pop.style.left = `${Math.max(8 - left, Math.min(0, viewportWidth - left - width - 8))}px`
  const below = Math.max(0, viewportHeight - (anchor.bottom || 0) - 14)
  const above = Math.max(0, (anchor.top || 0) - 14)
  const openAbove = below < 180 && above > below
  pop.style.top = openAbove ? 'auto' : 'calc(100% + 6px)'
  pop.style.bottom = openAbove ? 'calc(100% + 6px)' : 'auto'
  pop.style.maxHeight = `${Math.min(680, openAbove ? above : below)}px`
}

function setMenu(open) {
  const pop = $('filters-pop')
  const btn = $('filters-btn')
  if (open === !pop.hidden) return
  pop.hidden = !open
  btn.setAttribute('aria-expanded', String(open))
  if (open) {
    btn.scrollIntoView?.({ block: 'nearest' })
    positionMenu()
    const first = pop.querySelector('.opt-list [aria-checked="true"]') || pop.querySelector('button, input')
    first?.focus({ preventScroll: true })
    pop.scrollTop = 0
  } else btn.focus()
}

function hostLabel(h) {
  return h === 'local' ? t('host.thisMachine') : String(h).replace(/^ssh:/, '')
}

function ago(iso) {
  if (!iso) return t('ago.never')
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return t('ago.justNow')
  if (s < 3600) return t('ago.min', { n: Math.round(s / 60) })
  if (s < 86400) return t('ago.hour', { n: Math.round(s / 3600) })
  return t('ago.day', { n: Math.round(s / 86400) })
}

const SOURCE_ICONS = {
  local: '<path d="M4 5h16v10H4z"/><path d="M8 19h8M12 15v4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  ssh: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
}
const STATE_KEYS = new Set(['empty', 'off', 'ok', 'warning', 'error', 'loading'])
const stateWord = (s) => t(`state.${s}`)
const SOURCE_TYPE_KEYS = new Set(['orca', 'default', 'environment', 'extra'])

function sourceLabel(source) {
  if (source.kind !== 'folder') return source.label === 'This machine' ? t('host.thisMachine') : source.label
  const provider = source.provider === 'claude' ? 'Claude' : PROVIDER_LABELS[source.provider] || source.provider || t('src.transcripts')
  const parts = String(source.path || source.label || '').split(/[\\/]+/).filter(Boolean)
  const name = parts.at(-1) || t('src.root')
  const type = SOURCE_TYPE_KEYS.has(source.source) ? t(`src.type.${source.source}`) : t('src.type.extra')
  let id = name
  if (source.source === 'orca') id = (name === 'home' ? parts.at(-2) || name : name).slice(0, 8)
  else if (name === 'home' || name === 'claude' || name === 'codex') id = parts.slice(-2).join('/')
  return `${provider} · ${type} · ${id}`
}

function renderSources(r) {
  const list = r.sources || []
  const el = $('sources')
  const folders = list.filter((s) => s.kind === 'folder')
  const wasOpen = el.querySelector('details')?.open || false
  el.hidden = !list.length
  if (!list.length) return
  const locale = getLocale()
  const pill = (s, nested = false) => {
    const state = STATE_KEYS.has(s.state) ? s.state : 'ok'
    const database = s.provider === 'opencode' || s.provider === 'antigravity'
    const empty = database ? t('src.noDb') : t('src.noTranscripts')
    const emptyCap = database ? t('src.noDbCap') : t('src.noTranscriptsCap')
    const meta = state === 'off' ? t('src.turnedOff') : state === 'empty' ? empty : state === 'loading' ? t('src.connecting') : state === 'error' ? t('src.failed') : state === 'warning' ? (s.message || t('src.checkSettings')).toLowerCase().replace(/\.$/, '') : t('src.turnsAgo', { turns: compact(s.records || 0), ago: ago(s.lastScanAt) })
    const detail = [s.path || '', s.source ? t('src.sourcePrefix', { source: s.source }) : '', state === 'empty' ? emptyCap : stateWord(state), s.message, s.files !== undefined ? t('src.filesCount', { count: s.files }) : '', s.ms ? t('src.scannedIn', { ms: s.ms }) : '', s.latestRecordAt ? t('src.latestUsage', { time: new Date(s.latestRecordAt).toLocaleString(locale) }) : ''].filter(Boolean).join(' · ')
    const icon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SOURCE_ICONS[s.kind] || SOURCE_ICONS.local}</svg>`
    const label = sourceLabel(s)
    const display = nested ? label.split(' · ').slice(1).join(' · ') || label : label
    const inner = `${icon}<span class="state" aria-hidden="true"></span><span class="name">${esc(display)}</span><span class="meta">${esc(meta)}</span>`
    if (s.kind === 'folder' && s.path) {
      const on = state !== 'off'
      const action = on ? t('src.clickOff') : t('src.clickOn')
      return `<button type="button" class="src ${state}" data-source-path="${esc(s.path)}" aria-pressed="${on}" title="${esc(`${detail} · ${action}`)}" aria-label="${esc(`${label}: ${detail}. ${action}`)}">${inner}</button>`
    }
    return `<span class="src ${state}" title="${esc(detail)}" aria-label="${esc(`${label}: ${detail}`)}">${inner}</span>`
  }
  const warnings = list.filter((s) => ['error', 'warning'].includes(s.state)).length
  const machines = new Map()
  const machine = (id) => {
    if (!machines.has(id)) machines.set(id, { id, status: null, agents: new Map() })
    return machines.get(id)
  }
  const agent = (group, provider) => {
    if (!group.agents.has(provider)) group.agents.set(provider, [])
    return group.agents.get(provider)
  }
  for (const source of list.filter((s) => s.kind !== 'folder')) {
    const group = machine(source.host || source.id || (source.kind === 'local' ? 'local' : source.label))
    group.status = source
    for (const provider of source.agents || []) agent(group, provider)
  }
  for (const source of folders) {
    const group = machine(source.host || 'local')
    agent(group, source.provider || 'unknown').push(source)
  }
  // Default scan paths are probes, not proof that an Agent is installed.
  // Keep disabled roots so a user can turn an intentionally excluded source back on.
  for (const group of machines.values()) {
    const detected = new Set(group.status?.agents || [])
    for (const [provider, roots] of group.agents) {
      const found = roots.some((root) => ['ok', 'off'].includes(root.state) || root.files > 0 || root.records > 0 || root.latestRecordAt)
      if (!detected.has(provider) && !found) group.agents.delete(provider)
    }
  }
  const hierarchy = [...machines.values()].map((group) => {
    const status = group.status || { kind: group.id === 'local' ? 'local' : 'ssh', label: hostLabel(group.id), state: 'ok' }
    const agents = [...group.agents].map(([provider, roots]) => `<section class="source-agent" data-source-agent="${esc(provider)}">
      <h4 class="source-agent-heading"><span class="source-agent-dot" aria-hidden="true"></span>${esc(PROVIDER_LABELS[provider] || provider)}${roots.length ? `<span class="source-count">${esc(t(roots.length === 1 ? 'toolbar.folderOne' : 'toolbar.folderMany', { count: roots.length }))}${roots.some((s) => s.state === 'off') ? esc(t('src.summaryOff', { count: roots.filter((s) => s.state === 'off').length })) : ''}</span>` : ''}</h4>
      ${roots.length ? `<div class="source-agent-folders">${roots.map((root) => pill(root, true)).join('')}</div>` : `<p class="source-help">${esc(t('toolbar.remoteAgent'))}</p>`}
    </section>`).join('')
    return `<section class="source-machine" data-source-host="${esc(group.id)}">
      <header class="source-machine-heading">${pill(status)}</header>
      <div class="source-machine-agents">${agents || `<p class="source-help">${esc(t('toolbar.agentsUnavailable'))}</p>`}</div>
    </section>`
  })
  const machineCount = t(machines.size === 1 ? 'toolbar.machineOne' : 'toolbar.machineMany', { count: machines.size })
  el.innerHTML = `<details class="source-selector"${wasOpen ? ' open' : ''}>
    <summary title="${esc(t('toolbar.sourcesHint'))}">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/></svg>
      <span>${esc(t('sources.label'))}</span><span class="source-count">${esc(machineCount)}</span>
      ${warnings ? `<span class="source-attention">${esc(t(warnings === 1 ? 'toolbar.sourceWarning' : 'toolbar.sourceWarnings', { count: warnings }))}</span>` : ''}
      <svg class="source-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </summary>
    <div class="source-choices">
      <p class="source-help">${esc(t('toolbar.sourceHierarchy'))}</p>
      <div class="source-machines">${hierarchy.join('')}</div>
      <p class="source-help">${esc(t('toolbar.sourcesSettings'))}</p>
    </div>
  </details>`
  const problems = list.filter((s) => s.state === 'error' || s.state === 'warning')
  const notes = []
  if (r.scopeError) notes.push(t('src.scopeFallback', { err: r.scopeError.replace(/\.?$/, '.') }))
  for (const s of problems) notes.push(`${sourceLabel(s)}: ${s.message || stateWord(s.state)}`)
  $('notice').hidden = !notes.length
  $('notice').textContent = notes.join('  ·  ')
}

function renderRemoteHint(r) {
  const el = $('remote-hint')
  if (!el) return
  const ssh = (r?.sources || []).filter((s) => s.kind === 'ssh')
  if (!ssh.length) {
    el.textContent = t('remote.setup')
    el.hidden = false
    return
  }
  const failed = ssh.filter((s) => s.state === 'error' || s.state === 'warning')
  if (failed.length) {
    el.textContent = t('remote.authHint', { hosts: failed.map((s) => s.label || hostLabel(s.id)).join(', ') })
    el.hidden = false
    return
  }
  el.textContent = ''
  el.hidden = true
}

function renderModels(r) {
  const choices = [...new Set([...(r.models || (r.byModel || []).map((m) => m.model)), ...(state.models || [])])].sort()
  const query = state.modelSearch.trim().toLowerCase()
  const shown = choices.filter((model) => model.toLowerCase().includes(query))
  const focusedModel = document.activeElement?.dataset?.model
  $('models-all').setAttribute('aria-pressed', String(state.models === null))
  $('models').innerHTML = shown.length ? shown.map((model) => `<label class="model-option"><input type="checkbox" data-model="${esc(model)}"${state.models === null || state.models.includes(model) ? ' checked' : ''}><span>${esc(model)}</span></label>`).join('') : `<p class="muted model-empty">${esc(t('models.empty'))}</p>`
  if (focusedModel) [...$('models').querySelectorAll('input')].find((el) => el.dataset.model === focusedModel)?.focus()
}

function applyDates() {
  const startDate = $('start-date').value
  const endDate = $('end-date').value
  try {
    normalizeQuery({ range: 'custom', startDate, endDate })
  } catch (err) {
    $('date-error').textContent = t('err.dateRange', { min: MIN_USAGE_DATE, err: err.message })
    $('date-error').hidden = false
    $('start-date').setAttribute('aria-invalid', 'true')
    $('end-date').setAttribute('aria-invalid', 'true')
    return
  }
  $('date-error').hidden = true
  $('start-date').setAttribute('aria-invalid', 'false')
  $('end-date').setAttribute('aria-invalid', 'false')
  state.range = 'custom'
  state.rangePicked = true
  state.startDate = startDate
  state.endDate = endDate
  load()
}

function applyProjectDates() {
  const startDate = $('project-start-date').value
  const endDate = $('project-end-date').value
  try {
    normalizeQuery({ range: 'custom', startDate, endDate })
  } catch (err) {
    $('project-date-error').textContent = t('err.dateRange', { min: MIN_USAGE_DATE, err: err.message })
    $('project-date-error').hidden = false
    $('project-start-date').setAttribute('aria-invalid', 'true')
    $('project-end-date').setAttribute('aria-invalid', 'true')
    return
  }
  $('project-date-error').hidden = true
  $('project-start-date').setAttribute('aria-invalid', 'false')
  $('project-end-date').setAttribute('aria-invalid', 'false')
  state.projectRange = 'custom'
  state.projectStartDate = startDate
  state.projectEndDate = endDate
  syncProjectRangeButtons()
  loadProjects()
}

function syncProjectRangeButtons() {
  for (const b of $('project-ranges').querySelectorAll('button')) {
    b.setAttribute('aria-checked', String(b.dataset.range === state.projectRange))
  }
  $('project-custom-range').hidden = state.projectRange !== 'custom'
  $('project-date-hint').textContent = t('customRange.hintZone', { zone: timeZoneName() })
  syncRadioTabs()
}

function timeZoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || t('time.local') } catch { return t('time.local') }
}

async function toggleSource(button) {
  if (!button || button.disabled) return
  const path = button.dataset.sourcePath
  const enabled = button.getAttribute('aria-pressed') !== 'true'
  button.disabled = true
  try {
    await request('sources.toggle', { path, enabled })
    sessionPicker.stale = true
    $('live').textContent = enabled ? t('live.folderOn') : t('live.folderOff')
    await load()
  } catch (err) {
    const message = t('err.toggleFolder', { err: err?.message || err })
    if (state.view === 'projects') showProjectsStatus(message, true)
    else showStatus(message, true)
    button.disabled = false
  }
}

function legendItem(color, label, value) {
  return `<li><span class="sw" style="background:${color}"></span><span>${esc(label)}</span>${value !== undefined ? `<span class="v">${esc(value)}</span>` : ''}</li>`
}

// The readings and the animated SVG have different lifetimes. Never replace the card itself.
const kpiRows = new Map()
function updateKpiRow(id, html) {
  if (kpiRows.get(id) === html) return
  $(id).innerHTML = html
  kpiRows.set(id, html)
}

const usageBackgrounds = new Map()
function fitUsageBackdrop(id, report) {
  const backdrop = $(id)
  const card = backdrop?.parentElement
  if (!card) return
  // Only daily totals, the streak and the scene seed affect the waves and stars.
  const data = report ? [report.range, report.totals.turns, report.streak.current, ...(report.daily || []).map((d) => d.total)].join(':') : ''
  const previous = usageBackgrounds.get(id)
  if (previous?.data === data) return previous.draw()
  previous?.observer?.disconnect()
  let lastSize = ''
  let wasHidden = false
  const draw = () => {
    const width = card.clientWidth
    const height = card.clientHeight
    if (!width || !height) {
      wasHidden = true
      return
    }
    // The secondary readings can wrap into two rows. Keep the crest just
    // above them instead of letting the whale swim behind the numbers.
    const waterline = card.lastElementChild.offsetTop - 9
    const size = `${width}:${height}:${waterline}`
    if (size !== lastSize) {
      lastSize = size
      backdrop.innerHTML = pixelStatsBackground(report, { width, height, waterline, skyHour: usageSkyHour, artId: id })
    } else if (!wasHidden) return
    wasHidden = false
    // Use the document clock so a refresh, scope change or resize doesn't
    // send the whale back to the left edge halfway through a stroke.
    for (const animation of backdrop.getAnimations({ subtree: true })) animation.startTime = 0
  }
  draw()
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(draw) : null
  observer?.observe(card)
  usageBackgrounds.set(id, { data, draw, observer })
}

function renderKpis(r, shownTotal) {
  const tot = r.totals
  const exact = (n) => Number(n || 0).toLocaleString(getLocale())
  const daysCount = Math.max(1, (r.daily || []).length)
  const dailyAvgCost = tot.costUsd != null ? money(tot.costUsd / daysCount) : '—'
  const costValue = tot.costUsd == null ? '—' : money(tot.costUsd) + (tot.hasUnpriced ? '+' : '')
  const costNote = tot.hasUnpriced ? t('tile.someUnpriced') : (daysCount > 1 ? t('tile.dailyAvgCost', { cost: dailyAvgCost }) : t('tile.apiPrices'))

  const hit = tot.cacheHitRate ?? tot.cacheReuseRate
  const cacheParts = [
    { label: t('token.cacheRead'), value: tot.cacheRead || 0, color: TOKEN_COLORS.cacheRead },
    { label: t('token.cacheWrite'), value: tot.cacheWrite || 0, color: TOKEN_COLORS.cacheWrite },
    { label: t('token.uncachedInput'), value: tot.input || 0, color: TOKEN_COLORS.input },
  ]
  const cacheTip = esc(JSON.stringify({
    title: t('cache.title'),
    rows: [
      ['', t('cache.note')],
      [t('cache.hitRate'), pct1(hit)],
      ['', t('cache.hitFormula')],
      [t('cache.reuse'), pct1(tot.cacheReuseRate)],
      ['', t('cache.reuseFormula')],
      ...cacheParts.map((p) => [p.label, p.value]),
    ],
  }))
  const cacheNote = tot.cacheSavingsUsd > 0
    ? t('cache.subSaved', { reuse: pct1(tot.cacheReuseRate), saved: money(tot.cacheSavingsUsd) })
    : t('cache.sub', { reuse: pct1(tot.cacheReuseRate), written: compact(tot.cacheWrite) })

  const isToday = state.range === '1d'
  const avgPerSession = tot.sessions > 0 ? Math.round(shownTotal / tot.sessions) : 0
  const avgCostPerSession = tot.sessions > 0 && tot.costUsd != null ? money(tot.costUsd / tot.sessions) : '—'
  const thirdCell = isToday
    ? `<div><dt>${esc(t('tile.perSession'))}</dt><dd title="${esc(exact(avgPerSession))}">${esc(compact(avgPerSession))}</dd><span class="global-kpi-note">${esc(avgCostPerSession)}</span></div>`
    : `<div><dt>${esc(t('tile.today'))}</dt><dd title="${esc(exact(r.today?.total || 0))}">${esc(compact(r.today?.total || 0))}</dd><span class="global-kpi-note">${esc(r.today?.costUsd == null ? '—' : money(r.today.costUsd))}</span></div>`

  const turnsPerSess = tot.sessions > 0 ? (tot.turns / tot.sessions).toFixed(1) : '0'
  const streakVal = t(r.streak.current === 1 ? 'tile.streakOne' : 'tile.streakMany', { count: r.streak.current })

  $('kpis').hidden = false
  updateKpiRow('global-primary', `
      <div>
        <dt>${esc(t('tile.tokens'))}</dt>
        <dd title="${esc(t('hero.tokensTitle', { count: exact(shownTotal) }))}">${esc(compact(shownTotal))}</dd>
        <span class="global-kpi-note">${esc(t('tile.tokensSub', { in: compact(tot.input), out: compact(tot.output) }))}</span>
      </div>
      <div>
        <dt>${esc(t('tile.estCost'))}</dt>
        <dd>${esc(costValue)}</dd>
        <span class="global-kpi-note">${esc(costNote)}</span>
      </div>`)
  updateKpiRow('global-secondary', `
      <div class="global-kpi-cache" data-tip="${cacheTip}" tabindex="0" aria-label="${esc(t('cache.ariaLabel', { hit: pct1(hit), reuse: pct1(tot.cacheReuseRate) }))}">
        <dt>${esc(t('cache.label'))}</dt>
        <dd>${esc(pct1(hit))}</dd>
        <div class="global-kpi-meter">${segmentBar(cacheParts, { width: 200, height: 5, id: 'cache-meter' })}</div>
        <span class="global-kpi-note">${esc(cacheNote)}</span>
      </div>
      ${thirdCell}
      <div>
        <dt>${esc(t('tile.sessionsTurns'))}</dt>
        <dd>${esc(`${exact(tot.sessions)} / ${exact(tot.turns)}`)}</dd>
        <span class="global-kpi-note">${esc(t('tile.turnsPerSession', { n: turnsPerSess }))}</span>
      </div>
      <div>
        <dt>${esc(t('tile.streak'))}</dt>
        <dd>${esc(streakVal)}</dd>
        <span class="global-kpi-note">${esc(t('tile.streakLongest', { count: r.streak.longest }))}</span>
      </div>`)
  fitUsageBackdrop('banner', r)
}

const tokenKeys = (r) => (r.includeCache ?? state.cache) ? TOKEN_KEYS : ['input', 'output']
const trendWidth = () => Math.max(280, $('daily').clientWidth || 0)
let drawnTrendWidth = 0

function resizeTrend() {
  if (state.view !== 'global' || !$('trend-section').open) return
  if (state.trendMode !== 'calendar' && drawnTrendWidth !== trendWidth()) renderSection('trend-section')
}

function renderTrendSection(r) {
  const tot = r.totals
  const mode = state.trendMode

  for (const b of $('trend-mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.trendMode === mode))
  $('calendar-scale').hidden = mode !== 'calendar'
  $('daily-toggles').hidden = mode === 'calendar'

  if (mode === 'calendar') {
    $('daily-sub').textContent = t('activity.sub')
    $('daily').innerHTML = calendarHeatmap(r.calendar || [])
    $('daily-legend').innerHTML = ''
    return
  }
  const daily = r.daily || []
  const series = mode === 'provider'
    ? (r.seriesByProvider || [{ provider: r.byProvider?.[0]?.provider || 'claude', daily }]).map((s, i) => {
      const days = new Map((s.daily || []).map((d) => [d.day, d.total]))
      return { label: PROVIDER_LABELS[s.provider] || s.provider, color: providerColor(s.provider, i), values: daily.map((d) => days.get(d.day) || 0) }
    })
    : tokenKeys(r).map((k) => ({ label: tokenLabel(k), color: TOKEN_COLORS[k], values: daily.map((d) => d[k] || 0) }))
  $('daily-sub').textContent = [
    trendVisibility.tokens && trendVisibility.cost && t('trend.axes'),
    trendVisibility.tokens && !(r.includeCache ?? state.cache) && t('daily.subNoCache'),
    trendVisibility.cost && tot.hasUnpriced && t('tile.someUnpriced'),
  ].filter(Boolean).join(' · ')
  drawnTrendWidth = trendWidth()
  $('daily').innerHTML = usageCostTrend(daily, { series, width: drawnTrendWidth, height: 248, showTokens: trendVisibility.tokens, showCost: trendVisibility.cost })
  const toggle = (key, label, color) => {
    const icon = key === 'tokens'
      ? '<svg class="metric-icon metric-area-icon" viewBox="0 0 16 14" aria-hidden="true"><rect x="1" y="2" width="14" height="10" rx="1" fill="currentColor" fill-opacity=".4"/></svg>'
      : '<svg class="metric-icon metric-curve-icon" viewBox="0 0 16 14" aria-hidden="true"><path d="M1 11C4 11 4 3 8 3S12 10 15 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
    return `<button type="button" class="trend-legend-toggle" style="--metric-color:${color}" data-trend-visible="${key}" aria-pressed="${trendVisibility[key]}" title="${esc(t('trend.toggle', { name: label }))}">${icon}<span>${esc(label)}</span><span class="metric-switch" aria-hidden="true"><i></i></span></button>`
  }
  $('daily-toggles').innerHTML = toggle('tokens', t('metric.tokens'), 'var(--s1)')
    + toggle('cost', t('metric.cost'), 'var(--cost-line)')
  $('daily-legend').innerHTML = trendVisibility.tokens
    ? series.map((s) => legendItem(s.color, s.label, compact(s.values.reduce((a, b) => a + b, 0)))).join('') : ''
}

function renderCompositionSection(r) {
  const tot = r.totals
  const shownTotal = tot.total
  const segs = tokenKeys(r).map((k) => ({ label: tokenLabel(k), value: tot[k] || 0, color: TOKEN_COLORS[k] }))
  $('donut').innerHTML = donut(segs, { size: 124, thickness: 15 })
  $('mix-legend').innerHTML = segs.map((s) => legendItem(s.color, s.label, `${compact(s.value)} · ${shownTotal ? donutShare(s.value, shownTotal) : '0.0%'}`)).join('')

  const providers = r.byProvider || []
  const maxProv = Math.max(0, ...providers.map((p) => p.total))
  $('ov-providers').innerHTML = providers.map((p, i) => {
    const color = providerColor(p.provider, i)
    const label = PROVIDER_LABELS[p.provider] || p.provider
    const active = state.provider === p.provider
    const val = p.total
    const barW = maxProv > 0 ? Math.max(2, (val / maxProv) * 100) : 0
    const primary = compact(p.total)
    const secondary = p.costUsd == null ? t('ov.costUnpriced') : money(p.costUsd)
    const title = active ? t('ov.clearFilter', { name: label }) : t('ov.filterBy', { name: label })
    return `<li><button type="button" class="global-entity-btn" data-filter-provider="${esc(p.provider)}" aria-pressed="${active}" title="${esc(title)}">
      <div class="global-entity-top"><span class="sw" style="background:${color}"></span><span class="global-entity-name">${esc(label)}${p.sessions !== undefined ? `<span class="global-entity-pill">${esc(t('ov.sessions', { count: p.sessions.toLocaleString() }))}</span>` : ''}</span><span class="global-entity-amt">${esc(primary)}</span></div>
      <div class="global-entity-sub"><span>${esc(t('ov.ofTokens', { pct: pct(p.share) }))}</span><span>${esc(secondary)}</span></div>
      <div class="global-entity-bar"><i style="width:${barW.toFixed(1)}%;background:${color}"></i></div>
    </button></li>`
  }).join('')

  const byHost = r.byHost || []
  $('ov-hosts-wrap').hidden = byHost.length < 2 && state.host === 'all'
  if (!$('ov-hosts-wrap').hidden) {
    const maxHost = Math.max(0, ...byHost.map((h) => h.total))
    $('ov-hosts').innerHTML = byHost.map((h) => {
      const label = hostLabel(h.host)
      const active = state.host === h.host
      const val = h.total
      const barW = maxHost > 0 ? Math.max(2, (val / maxHost) * 100) : 0
      const primary = compact(h.total)
      const secondary = h.costUsd == null ? t('ov.costUnpriced') : money(h.costUsd)
      const title = active ? t('ov.clearFilter', { name: label }) : t('ov.filterBy', { name: label })
      return `<li><button type="button" class="global-entity-btn" data-filter-host="${esc(h.host)}" aria-pressed="${active}" title="${esc(title)}">
        <div class="global-entity-top"><span class="sw" style="background:var(--muted-fg)"></span><span class="global-entity-name">${esc(label)}<span class="global-entity-pill">${esc(t('ov.sessions', { count: (h.sessions ?? 0).toLocaleString() }))}</span></span><span class="global-entity-amt">${esc(primary)}</span></div>
        <div class="global-entity-sub"><span>${esc(t('ov.ofTokens', { pct: pct(h.share) }))}</span><span>${esc(secondary)}</span></div>
        <div class="global-entity-bar"><i style="width:${barW.toFixed(1)}%;background:var(--muted-fg)"></i></div>
      </button></li>`
    }).join('')
  } else {
    $('ov-hosts').innerHTML = ''
  }
}

function renderRanking(r) {
  const mode = state.ranking
  const detailed = mode === 'day-model'
  const byProject = mode === 'project'
  const includeCache = r.includeCache ?? state.cache
  const exact = (n) => Number(n || 0).toLocaleString(getLocale())
  const text = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  const nameCompare = (a, b) => text(String(a.model ?? a.name ?? ''), String(b.model ?? b.name ?? '')) || text(String(a.provider ?? ''), String(b.provider ?? ''))
  const dateCompare = (a, b) => text(String(a.day ?? ''), String(b.day ?? ''))
  const sortRows = (rows) => {
    if (state.sort === 'date-desc') rows.sort((a, b) => dateCompare(b, a) || nameCompare(a, b))
    else if (state.sort === 'date-asc') rows.sort((a, b) => dateCompare(a, b) || nameCompare(a, b))
    else if (state.sort === 'model-asc') rows.sort((a, b) => nameCompare(a, b) || dateCompare(b, a))
    else if (state.sort === 'tokens-desc') rows.sort((a, b) => b.tokens - a.tokens || nameCompare(a, b))
    else if (state.sort === 'tokens-asc') rows.sort((a, b) => a.tokens - b.tokens || nameCompare(a, b))
    else if (state.sort === 'cost-desc') rows.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.tokens - a.tokens)
    else if (state.sort === 'cost-asc') rows.sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity) || a.tokens - b.tokens)
    else if (detailed) rows.sort((a, b) => dateCompare(b, a) || nameCompare(a, b))
    return rows
  }
  for (const b of $('bd-mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === mode))
  $('rank-sort').value = state.sort
  $('rank-note').textContent = detailed
    ? t('rank.noteDetailed', { cache: includeCache ? t('rank.includes') : t('rank.excludes') })
    : t('rank.noteSummary', { cache: includeCache ? t('rank.include') : t('rank.exclude') })

  $('ranking-list-wrap').hidden = detailed
  $('ranking-table-wrap').hidden = !detailed
  $('breakdown').classList.toggle('detail', detailed)

  if (detailed) {
    const rows = sortRows((r.byDayModel || []).map((row) => ({ ...row, tokens: row.total, cost: row.costUsd })))
    const columns = [t('rank.colDate'), t('rank.colProvider'), t('rank.colModel'), t('rank.colInput'), t('rank.colOutput'), t('rank.colCacheRead'), t('rank.colCacheWrite'), t('rank.colTotal'), t('rank.colCost')]
    const head = `<thead><tr>${columns.map((label) => `<th scope="col">${esc(label)}</th>`).join('')}</tr></thead>`
    const body = rows.length
      ? rows.map((row) => `<tr><td>${esc(row.day)}</td><td>${esc(PROVIDER_LABELS[row.provider] || row.provider)}</td><td>${esc(row.model)}</td>${['input', 'output', 'cacheRead', 'cacheWrite', 'total'].map((key) => `<td>${esc(exact(row[key]))}</td>`).join('')}<td${row.costUsd == null ? ' class="muted"' : ''}>${row.costUsd == null ? '—' : money(row.costUsd)}</td></tr>`).join('')
      : `<tr><td colspan="${columns.length}" class="muted" style="text-align:center">${esc(t('rank.noRows'))}</td></tr>`
    $('breakdown').innerHTML = head + `<tbody>${body}</tbody>`
    return
  }

  const providers = r.byProvider || []
  const colorOf = (p) => providerColor(p, Math.max(0, providers.findIndex((x) => x.provider === p)))
  const rows = byProject
    ? (r.byProject || []).map((p) => ({ name: p.project, model: p.project, provider: null, cost: p.costUsd ?? null, tokens: p.total, share: p.share, sessions: p.sessions }))
    : (r.byModel || []).map((m) => ({ name: m.model, model: m.model, provider: m.provider, cost: m.costUsd, tokens: m.total, share: m.share, sessions: m.sessions }))
  sortRows(rows)
  if (!rows.length) {
    $('ranking-list-wrap').innerHTML = `<p class="global-rank-empty">${esc(t('rank.noRows'))}</p>`
    return
  }
  const metricKey = (x) => x.tokens
  const top = Math.max(0, ...rows.map(metricKey))
  const items = rows.map((x) => {
    const color = byProject ? 'var(--s1)' : colorOf(x.provider)
    const width = top > 0 ? Math.max(2, (metricKey(x) / top) * 100) : 0
    const dot = !byProject && x.provider ? `<span class="global-rank-dot" style="background:${color}"></span>` : ''
    const provPill = !byProject && x.provider ? `<span class="session-model-provider">${esc(PROVIDER_LABELS[x.provider] || x.provider)}</span>` : ''
    const sessPill = x.sessions ? `<span class="session-model-provider">${esc(t('ov.sessions', { count: x.sessions.toLocaleString() }))}</span>` : ''
    const shareStr = x.share < 0.001 && x.share > 0 ? '<0.1%' : `${(x.share * 100).toFixed(1)}%`
    const costStr = x.cost == null ? '—' : money(x.cost)
    const tokStr = compact(x.tokens)
    const primary = tokStr
    const secondary = `${costStr} · ${shareStr}`
    return `<li><div class="global-rank-row">
      <div class="global-rank-main">
        <span class="global-rank-title">${dot}<span>${esc(x.name)}</span>${provPill}${sessPill}</span>
        <div class="global-rank-track"><span class="global-rank-bar-fill" style="width:${width.toFixed(1)}%;background:${color}"></span></div>
      </div>
      <div class="global-rank-nums"><strong title="${esc(t('hero.tokensTitle', { count: exact(x.tokens) }))}">${esc(primary)}</strong><span>${esc(secondary)}</span></div>
    </div></li>`
  }).join('')
  $('ranking-list-wrap').innerHTML = `<ol class="global-rank-list">${items}</ol>`
}

const sections = {
  'trend-section': renderTrendSection,
  'mix-section': renderCompositionSection,
  'ranking-section': renderRanking,
  'rhythm-section': (r) => { $('punch').innerHTML = punchCard(r.punchCard) },
}

function renderSection(id) {
  const r = state.report
  if (!r || state.view !== 'global') return
  // Summaries stay up to date even while the expensive chart or table is folded.
  if (id === 'trend-section') {
    $('peak').textContent = r.peakDay ? t('activity.best', { day: prettyDay(r.peakDay.day), total: compact(r.peakDay.total) }) : ''
  } else if (id === 'mix-section') {
    $('mix-meta').textContent = t('ov.sessionsTurns', { sessions: r.totals.sessions.toLocaleString(), turns: r.totals.turns.toLocaleString() })
  } else if (id === 'ranking-section') {
    const rows = state.ranking === 'day-model' ? r.byDayModel : state.ranking === 'project' ? r.byProject : r.byModel
    $('rank-meta').textContent = rows?.length ? t('rank.metaCount', { count: rows.length }) : ''
  }
  if ($(id).open) sections[id](r)
}

export function render() {
  const r = state.report
  if (!r || state.view !== 'global') return
  state.needsRender = false
  renderNote()
  renderControls(r, { scope: true })
  const tot = r.totals
  const empty = tot.turns === 0
  $('status').hidden = !empty
  if (empty) {
    $('status').textContent = t('status.noUsageMatch')
    $('status').classList.remove('error')
  }
  $('content').hidden = false

  renderKpis(r, tot.total)
  for (const id of Object.keys(sections)) renderSection(id)
  renderSources(r)
  renderRemoteHint(r)
  syncRadioTabs()
  positionMenu()
}

// Range, filters, model list and date hint. Both the global report and the project page use it;
// only the scope switch is global-only.
function renderControls(r, { scope }) {
  const zone = timeZoneName()
  $('date-hint').textContent = t('customRange.hintZone', { zone })

  for (const b of $('ranges').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.range === state.range))
  const providers = r.providers || []
  const hosts = r.hosts || []
  const focused = document.activeElement
  const focusGroup = focused?.closest?.('.opt-list')?.id
  const opt = (attr, value, label, checked) => `<button type="button" role="radio" data-${attr}="${esc(value)}" aria-checked="${checked}"><span class="dot" aria-hidden="true"></span><span><b>${esc(label)}</b></span></button>`
  const showHosts = hosts.length > 1 || state.host !== 'all'
  $('sec-hosts').hidden = !showHosts
  $('hosts').innerHTML = showHosts ? ['all', ...hosts].map((h) => opt('host', h, h === 'all' ? t('filters.allMachines') : hostLabel(h), h === state.host)).join('') : ''
  const showProviders = providers.length > 1 || state.provider !== 'all'
  $('sec-providers').hidden = !showProviders
  $('providers').innerHTML = showProviders ? ['all', ...providers].map((p) => opt('provider', p, p === 'all' ? t('filters.allProviders') : PROVIDER_LABELS[p] || p, p === state.provider)).join('') : ''
  $('sec-scope').hidden = !scope
  for (const b of $('scope').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.scope === state.scope))
  $('cache').checked = state.cache
  renderModels(r)
  renderChips()
  if (focusGroup && !$('filters-pop').hidden) $(focusGroup)?.querySelector('[aria-checked="true"]')?.focus()
}

// --- Projects: the Orca project you are in, and the workspaces inside it ----------------------

function showProjects() {
  if (!state.projectsStarted) {
    state.projectsStarted = true
    firstLoadProjects()
  } else if (state.projectsStale || !state.projects || state.projectsKey !== JSON.stringify(projectInput())) {
    loadProjects()
  } else {
    renderProjects()
  }
}

function firstLoadProjects() {
  loadProjects()
}


async function loadProjects(refresh = false) {
  if (state.view !== 'projects') {
    state.projectsStale = true
    return
  }
  if (state.projectsBusy) {
    state.projectsAgain = true
    return
  }
  state.projectsStale = false
  state.projectsBusy = true
  const read = ++state.projectsRead
  updateBusy()
  $('projects-status').hidden = true
  const errAction = $('projects-error-action')
  if (errAction) errAction.hidden = true
  if (!state.projects) {
    $('projects-skeleton').hidden = false
    $('projects-body').hidden = true
  }
  try {
    const input = projectInput()
    state.projectsKey = JSON.stringify(input)
    if (refresh) input.refresh = true
    const report = await request('usage.projects', input)
    if (read !== state.projectsRead) return
    state.projects = report
    if (state.view !== 'projects') return
    renderProjects()
    $('live').textContent = refresh ? t('live.refreshed', { total: compact(report.totals.total) }) : ''
  } catch (err) {
    if (read !== state.projectsRead) return
    state.projectsStale = true
    if (state.view === 'projects') showProjectsStatus(t('err.loadUsage', { err: err?.message || err }), true)
  } finally {
    if (read === state.projectsRead) {
      state.projectsBusy = false
      $('projects-skeleton').hidden = true
      updateBusy()
    }
    if (state.projectsAgain) {
      state.projectsAgain = false
      loadProjects()
    }
  }
}

function showProjectsStatus(text, isError = false) {
  const el = $('projects-status')
  el.textContent = text
  el.classList.toggle('error', isError)
  el.hidden = false
  const action = $('projects-error-action')
  if (action) action.hidden = !isError
  if (isError) $('projects-body').hidden = true
}

// The project of the workspace Orca has focused. The page follows it unless a project was picked.
function focusedProject(r) {
  const focus = r?.focused
  if (!focus) return null
  return r.projects.find((project) => (focus.projectId && project.id === focus.projectId)
    || (focus.path && project.workspaces.some((workspace) => workspace.path === focus.path))) ?? null
}

// A focused remote workspace stays hidden until the person allows SSH access to its host, and an
// unmatched focused workspace never falls back to an unrelated local project.
function focusedProjectBlock(r) {
  const focus = r?.focused
  if (!focus) return null
  if (focus.matched === false) return { key: 'projects.focusUnavailable' }
  if (focus.remote === true && !r.remoteAuthorized) {
    const name = focus.projectName || focus.displayName || focus.branch || t('projects.remoteWorkspace')
    return { key: 'projects.remoteAuthRequired', values: { name } }
  }
  return null
}

function renderProjects() {
  const r = state.projects
  if (!r || state.view !== 'projects') return
  $('projects-skeleton').hidden = true
  const blocked = focusedProjectBlock(r)
  if (blocked) {
    $('projects-status').hidden = false
    $('projects-status').textContent = t(blocked.key, blocked.values)
    $('projects-status').classList.remove('error')
    const projErrAction = $('projects-error-action')
    if (projErrAction) projErrAction.hidden = true
    $('projects-body').hidden = true
    return
  }
  const noProjects = r.projects.length === 0
  $('projects-status').hidden = !noProjects
  const projErrAction = $('projects-error-action')
  if (projErrAction) projErrAction.hidden = true
  if (noProjects) {
    $('projects-status').textContent = t('projects.none')
    $('projects-status').classList.remove('error')
    $('projects-body').hidden = true
    return
  }
  $('projects-body').hidden = false
  const focused = focusedProject(r)
  const before = state.projectId
  if (focused) state.projectId = focused.id
  if (!r.projects.some((project) => project.id === state.projectId)) state.projectId = r.projects[0]?.id ?? null
  if (state.projectId !== before) {
    state.workspaceId = 'all'
    globalThis.scrollTo?.({ top: 0 })
  }
  const project = r.projects.find((entry) => entry.id === state.projectId)
  const workspaces = project?.workspaces || []
  if (state.workspaceId !== 'all' && !workspaces.some((workspace) => workspaceKey(workspace) === state.workspaceId)) state.workspaceId = 'all'
  const workspace = workspaces.find((entry) => workspaceKey(entry) === state.workspaceId) || null
  renderProjectNotes(r, workspace)
  renderProjectWorkspaceFilter(project)
  renderProjectView(r, project, workspace)
  const following = Boolean(focused && focused.id === state.projectId)
  $('project-follow').hidden = !following
  $('project-follow').textContent = following ? t('projects.followingShort') : ''
  $('project-follow').title = following ? t('projects.following') : ''
  syncProjectRangeButtons()
  positionMenu()
}

function workspaceKey(workspace) {
  return String(workspace?.id ?? workspace?.path ?? workspace?.name ?? '')
}

function workspaceLabel(workspace) {
  const bits = [workspace.name]
  if (workspace.branch && workspace.branch !== workspace.name) bits.push(workspace.branch)
  if (workspace.archived) bits.push(t('projects.archived'))
  return bits.join(' · ')
}

function renderProjectWorkspaceFilter(project) {
  const filter = $('project-workspace-filter')
  const select = $('project-workspace')
  const workspaces = project?.workspaces || []
  filter.hidden = workspaces.length === 0
  if (filter.hidden) {
    state.workspaceId = 'all'
    select.innerHTML = ''
    select.dataset.signature = ''
    return
  }
  const signature = JSON.stringify([getLocale(), workspaces.map((workspace) => [workspaceKey(workspace), workspaceLabel(workspace)])])
  if (select.dataset.signature !== signature) {
    select.innerHTML = [
      `<option value="all">${esc(t('projects.allWorkspaces'))}</option>`,
      ...workspaces.map((workspace) => `<option value="${esc(workspaceKey(workspace))}">${esc(workspaceLabel(workspace))}</option>`),
    ].join('')
    select.dataset.signature = signature
  }
  select.value = state.workspaceId
  select.setAttribute('aria-label', t('projects.workspaceFilter'))
}

function selectProjectWorkspace(id) {
  const next = id || 'all'
  if (next === state.workspaceId) return
  state.workspaceId = next
  if (state.projects) renderProjects()
}

function renderProjectNotes(r, workspace = null) {
  const notes = []
  if (workspace && workspace.turns === 0) notes.push(t('projects.workspaceNoUsage'))
  else if (!workspace && r.totals.turns === 0) notes.push(t('projects.noUsageRange'))
  if (r.focused?.remote && r.remoteAuthorized && r.focused.remoteHasUsage === false) notes.push(t('projects.remoteUsageHint'))
  if (r.workspaceError) notes.push(t('projects.stale', { err: r.workspaceError }))
  if (r.workspacesTruncated) notes.push(t('projects.truncated'))
  $('projects-note').hidden = !notes.length
  $('projects-note').textContent = notes.join('  ·  ')
}

function projectCostLabel(item) {
  if (item.costUsd == null) return '—'
  return money(item.costUsd) + (item.hasUnpriced ? '+' : '')
}

function renderProjectKpis(project, r, { daily = project.daily } = {}) {
  const sessions = project.sessions || 0
  const turns = project.turns || 0
  const days = Array.isArray(daily) ? daily.length : 0
  const dailyAverage = days > 0 ? project.total / days : 0
  const reads = (project.input || 0) + (project.cacheRead || 0)
  const reuse = reads > 0 ? project.cacheRead / reads : 0
  const hit = reads + (project.cacheWrite || 0) > 0 ? project.cacheRead / (reads + project.cacheWrite) : 0
  const last = project.lastAt ? shortDate(project.lastAt) : '—'
  $('projects-kpis').hidden = false
  updateKpiRow('project-primary', `
    <div>
      <dt>${esc(t('tile.tokens'))}</dt>
      <dd>${esc(compact(project.total))}</dd>
      <span class="global-kpi-note">${esc(t('projects.tokensRangeSub', { daily: compact(dailyAverage), in: compact(project.input), out: compact(project.output) }))}</span>
    </div>
    <div>
      <dt>${esc(t('tile.estCost'))}</dt>
      <dd>${esc(projectCostLabel(project))}</dd>
      <span class="global-kpi-note">${esc(project.hasUnpriced ? t('tile.someUnpriced') : t('tile.apiPrices'))}</span>
    </div>`)
  updateKpiRow('project-secondary', `
    <div>
      <dt>${esc(t('projects.sessionsTurns'))}</dt>
      <dd>${esc(`${sessions.toLocaleString(getLocale())} / ${turns.toLocaleString(getLocale())}`)}</dd>
      <span class="global-kpi-note">${esc(t('tile.turnsPerSession', { n: sessions > 0 ? (turns / sessions).toFixed(1) : '0' }))}</span>
    </div>
    <div>
      <dt>${esc(t('cache.label'))}</dt>
      <dd>${esc(pct1(hit))}</dd>
      <span class="global-kpi-note">${esc(t('cache.sub', { reuse: pct1(reuse), written: compact(project.cacheWrite) }))}</span>
    </div>
    <div>
      <dt>${esc(t('projects.lastActive'))}</dt>
      <dd>${esc(last)}</dd>
    </div>`)
  fitUsageBackdrop('project-banner', {
    range: r.range,
    generatedAt: r.generatedAt,
    daily: daily || [],
    totals: { turns, total: project.total },
    streak: { current: 0 },
  })
}

function renderProjectView(r, project = null, workspace = null) {
  project ??= r.projects.find((entry) => entry.id === state.projectId)
  if (!project) {
    $('project-title').textContent = '—'
    $('project-meta').innerHTML = ''
    $('project-trend').innerHTML = ''
    $('project-workspaces').innerHTML = ''
    $('project-models').innerHTML = ''
    $('project-trend-section').hidden = true
    $('project-models-section').hidden = true
    $('projects-kpis').hidden = true
    return
  }
  $('project-title').textContent = project.name
  $('project-title').title = project.name
  const view = workspace || project
  const viewHost = workspace?.hostId || project.hostId
  const viewHostLabel = workspace?.hostLabel || project.hostLabel || (viewHost ? hostLabel(viewHost) : t('projects.thisMachine'))
  const pills = [
    `<span class="session-agent">${esc(viewHostLabel)}</span>`,
    workspace
      ? `<span class="session-agent">${esc(workspace.name)}</span>`
      : `<span class="session-agent">${esc(t(project.workspaceCount === 1 ? 'projects.workspaceOne' : 'projects.workspaceMany', { count: project.workspaceCount.toLocaleString(getLocale()) }))}</span>`,
  ]
  if (project.archivedWorkspaceCount) {
    pills.push(`<span class="session-agent">${esc(t(project.archivedWorkspaceCount === 1 ? 'projects.archivedOne' : 'projects.archivedMany', { count: project.archivedWorkspaceCount.toLocaleString(getLocale()) }))}</span>`)
  }
  $('project-meta').innerHTML = pills.join('')
  renderProjectKpis(view, r)
  $('project-ws-title').textContent = t('projects.workspaces')
  const hourly = r.startDate === r.endDate && Array.isArray(view.hourly) ? view.hourly : null
  if (hourly) {
    const activeHours = hourly.filter((total) => Number(total) > 0).length
    $('project-trend-title').textContent = t(r.range === '1d' ? 'projects.trendToday' : 'projects.trendHourly')
    $('project-trend-meta').textContent = `${prettyDay(r.startDate)} · ${t(activeHours === 1 ? 'projects.activeHourOne' : 'projects.activeHourMany', { count: activeHours.toLocaleString(getLocale()) })}`
  } else {
    const activeDays = (view.daily || []).filter((day) => day.total > 0).length
    $('project-trend-title').textContent = t('projects.trend')
    $('project-trend-meta').textContent = `${prettyDay(r.startDate)} – ${prettyDay(r.endDate)} · ${t('projects.activeDays', { count: activeDays.toLocaleString(getLocale()) })}`
  }
  $('project-ws-meta').textContent = t(project.workspaceCount === 1 ? 'projects.workspaceOne' : 'projects.workspaceMany', { count: project.workspaceCount.toLocaleString(getLocale()) })
  const modelCount = (view.models || []).filter((model) => model.total > 0).length
  $('project-models-meta').textContent = modelCount ? t('projects.modelCount', { count: modelCount.toLocaleString(getLocale()) }) : ''
  renderProjectTrend(view.daily, hourly)
  renderWorkspaceTable(project.workspaces, state.workspaceId)
  renderProjectModels(view.models)
}

function renderProjectHourly(hourly) {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, total: Number(hourly[hour]) || 0 }))
  const peak = buckets.reduce((highest, bucket) => bucket.total > highest.total ? bucket : highest, buckets[0])
  let latest = buckets[0]
  for (const bucket of buckets) if (bucket.total > 0) latest = bucket
  const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`
  const hourRange = (hour) => `${hourLabel(hour)}–${hourLabel(hour + 1)}`
  const label = (bucket) => `${hourRange(bucket.hour)} · ${t('hero.tokensTitle', { count: bucket.total.toLocaleString(getLocale()) })}`
  const bars = buckets.map((bucket) => `<i${bucket === latest ? ' class="recent"' : ''} style="--height:${peak.total ? (100 * bucket.total / peak.total).toFixed(1) : 0}%" title="${esc(label(bucket))}"></i>`).join('')
  return `<div class="session-activity-bars project-activity-bars" aria-hidden="true" style="--bars:${buckets.length}">${bars}</div>
    <div class="session-activity-row muted" aria-hidden="true"><span>${hourLabel(0)}</span><span>${hourLabel(23)}</span></div>
    <dl class="session-activity-reading project-activity-reading">
      <div><dt>${esc(t('session.latestBucket'))}</dt><dd>${esc(compact(latest.total))}</dd></div>
      <div title="${esc(t('session.peak', { total: compact(peak.total), time: hourRange(peak.hour) }))}"><dt>${esc(t('session.peakBucket'))}</dt><dd>${esc(compact(peak.total))}</dd></div>
    </dl>`
}

function renderProjectTrend(daily, hourly = null) {
  if (Array.isArray(hourly)) {
    const live = hourly.some((total) => Number(total) > 0)
    $('project-trend-section').hidden = !live
    $('project-trend').innerHTML = live ? renderProjectHourly(hourly) : ''
    return
  }
  const list = daily || []
  const live = list.some((day) => day.total > 0)
  $('project-trend-section').hidden = !live
  if (!live) {
    $('project-trend').innerHTML = ''
    return
  }
  const width = Math.max(280, ($('project-trend').clientWidth || 0) - 2 || 560)
  $('project-trend').innerHTML = areaTrend([{ provider: 'tokens', daily: list }], {
    width, height: 170, id: 'project-trend', label: t('projects.trend'), rowLabel: t('tile.tokens'),
  })
}

function barWidth(value, list) {
  const max = Math.max(0, ...list.map((item) => item.total))
  return max > 0 ? Math.max(2, (value / max) * 100).toFixed(1) : '0'
}

function renderWorkspaceTable(workspaces, selectedId = 'all') {
  const rows = (workspaces || []).map((workspace) => {
    const key = workspaceKey(workspace)
    const selected = selectedId !== 'all' && key === selectedId
    const cost = workspace.costUsd == null || (workspace.hasUnpriced && workspace.costUsd === 0)
      ? t('ov.costUnpriced') : money(workspace.costUsd) + (workspace.hasUnpriced ? '+' : '')
    const branch = workspace.branch && workspace.branch !== workspace.name ? `<span class="project-ws-branch">${esc(workspace.branch)}</span>` : ''
    const archived = workspace.archived ? `<span class="project-pill">${esc(t('projects.archived'))}</span>` : ''
    const meta = branch || archived ? `<span class="project-ws-meta">${branch}${archived}</span>` : ''
    return `<tr class="${selected ? 'is-selected' : ''}">
      <td><button type="button" class="project-ws-name" data-workspace-id="${esc(key)}" aria-pressed="${selected}" title="${esc(workspace.name)}" aria-label="${esc(t('projects.selectWorkspace', { name: workspace.name }))}">${esc(workspace.name)}</button>${meta}</td>
      <td class="muted">${esc(t(workspace.kind === 'folder' ? 'projects.folder' : 'projects.worktree'))}</td>
      <td class="project-ws-tokens"><span class="project-ws-tokens-inner"><span class="project-ws-bar"><i style="width:${barWidth(workspace.total, workspaces)}%"></i></span><span class="project-ws-tokens-val">${esc(compact(workspace.total))}</span></span></td>
      <td>${esc(cost)}</td>
      <td>${esc(workspace.sessions.toLocaleString(getLocale()))}</td>
      <td class="muted">${esc(workspace.lastAt ? shortDate(workspace.lastAt) : '—')}</td>
    </tr>`
  }).join('')
  $('project-workspaces').innerHTML = `<thead><tr>
      <th scope="col">${esc(t('projects.colWorkspace'))}</th>
      <th scope="col">${esc(t('projects.colType'))}</th>
      <th scope="col">${esc(t('tile.tokens'))}</th>
      <th scope="col">${esc(t('tile.estCost'))}</th>
      <th scope="col">${esc(t('projects.colSessions'))}</th>
      <th scope="col">${esc(t('projects.colLast'))}</th>
    </tr></thead><tbody>${rows || `<tr><td colspan="6" class="muted">${esc(t('projects.noWorkspaces'))}</td></tr>`}</tbody>`
}

function renderProjectModels(models) {
  const list = (models || []).filter((model) => model.total > 0)
  $('project-models-section').hidden = !list.length
  if (!list.length) {
    $('project-models').innerHTML = ''
    return
  }
  const width = Math.max(280, Math.min(($('project-models').clientWidth || 0) - 2 || 560, 640))
  $('project-models').innerHTML = hBars(list.map((model) => ({
    label: model.model || '—',
    value: model.total,
    note: `${compact(model.total)} · ${model.costUsd == null ? '—' : money(model.costUsd)}`,
  })), { width })
}

function onFocusChanged() {
  if ($('session-picker')?.open) {
    resetSessionPaging()
    sessionPicker.workspace = null
    sessionPicker.choices = []
    loadSessionChoices()
  }
  if (state.view === 'projects') return loadProjects()
  state.projectsStale = true
}

function shortDate(iso) {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString(getLocale(), { month: 'short', day: 'numeric' })
}

let lastPriceLine = null
function renderPrices() {
  const hasPrices = Boolean(state.prices)
  $('prices').hidden = !hasPrices
  $('prices-empty').hidden = hasPrices
  if (hasPrices) {
    const html = priceLine(state.prices)
    if (html !== lastPriceLine) {
      lastPriceLine = html
      $('prices').innerHTML = html
    }
    return
  }
  lastPriceLine = ''
  $('prices').innerHTML = ''
  $('prices-empty').textContent = t(state.pricesLoading ? 'prices.loading' : 'prices.empty')
}

function setPricesOpen(open) {
  const pop = $('prices-pop')
  const btn = $('prices-btn')
  if (open === (btn.getAttribute('aria-expanded') === 'true')) return
  pop.hidden = !open
  btn.setAttribute('aria-expanded', String(open))
  if (!open) return
  if (!state.prices || state.pricesStale) loadPrices()
  else renderPrices()
}

function renderNote() {
  let seen = false
  try { seen = globalThis.localStorage?.getItem(NOTE_KEY) === '1' } catch {}
  const el = $('note')
  if (seen || !el.hidden) return
  el.innerHTML = `${esc(t('note.pricing120'))} <button type="button" class="link-btn" id="note-ok">${esc(t('note.gotIt'))}</button>`
  el.hidden = false
}

async function firstLoad() {
  readDefaultRange()
  const slow = globalThis.setTimeout?.(() => { if (!state.report && !state.busy) load() }, 1500)
  if (defaultRangeWaiters) await new Promise((resolve) => defaultRangeWaiters.push(resolve))
  globalThis.clearTimeout?.(slow)
  const range = state.defaultRange
  let moved = false
  if (!state.rangePicked && state.range !== range) {
    state.range = range
    for (const b of $('ranges').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.range === range))
    syncRadioTabs()
    moved = true
  }
  if (moved || (!state.report && !state.busy)) load()
}

let defaultRangeReads = 0
let defaultRangeApplied = 0
let defaultRangeWaiters = null
function readDefaultRange() {
  const read = ++defaultRangeReads
  defaultRangeWaiters ??= []
  Promise.resolve()
    .then(() => host?.settings?.get?.('defaultRange'))
    .then((range) => {
      if (read < defaultRangeApplied || (range !== 'all' && !RANGE_DAYS.has(range))) return
      defaultRangeApplied = read
      state.defaultRange = range
    }, () => {})
    .then(() => {
      if (read !== defaultRangeReads) return
      const waiters = defaultRangeWaiters
      defaultRangeWaiters = null
      for (const resolve of waiters) resolve()
    })
}

let priceRead = null
async function loadPrices() {
  const read = { report: state.report }
  priceRead = read
  state.pricesStale = false
  state.pricesLoading = !state.prices
  if (state.pricesLoading) renderPrices()
  try {
    const prices = await request('prices.status')
    if (read !== priceRead) return
    // A report can finish first when a local override changes during a status read.
    if (prices && state.report !== read.report && state.report?.prices && prices.version !== state.report.prices.version) {
      state.pricesStale = true
      if (state.view === 'global' || !$('prices-pop').hidden) return loadPrices()
    }
    state.prices = prices
  } catch {
    if (read !== priceRead) return
    state.prices = null
    state.pricesStale = true
  }
  priceRead = null
  state.pricesLoading = false
  renderPrices()
}

async function priceAction(action) {
  if (action === 'sync') {
    setPricesOpen(false)
    return openSync()
  }
  try {
    await request(action === 'undo' ? 'prices.undo' : 'prices.reset')
    $('live').textContent = action === 'undo' ? t('live.pricesUndo') : t('live.pricesReset')
    state.pricesStale = true
    loadPrices()
  } catch (err) {
    showStatus(t('err.changePrices', { err: err?.message || err }), true)
  }
}

async function openSync() {
  const dlg = $('sync-dlg')
  $('sync-body').innerHTML = `<p class="muted">${esc(t('sync.fetching'))}</p>`
  $('sync-apply').disabled = true
  state.sync = null
  if (!dlg.open) dlg.showModal?.()
  try {
    state.sync = await request('prices.sync')
    $('sync-body').innerHTML = syncBody(state.sync)
    $('sync-apply').disabled = !changedSyncRows(state.sync.rows).some((r) => r.status !== 'overridden')
  } catch (err) {
    $('sync-body').innerHTML = `<p class="status error">${esc(t('err.fetchPrices', { err: err?.message || err }))}</p>`
  }
}

async function applySync() {
  if (!state.sync) return
  const keys = [...$('sync-body').querySelectorAll('input[type=checkbox][data-key]')].filter((b) => b.checked && !b.disabled).map((b) => b.dataset.key)
  $('sync-apply').disabled = true
  try {
    await request('prices.apply', { diffId: state.sync.diffId, keys })
    $('sync-dlg').close?.()
    $('live').textContent = t(keys.length === 1 ? 'live.pricesAppliedOne' : 'live.pricesAppliedMany', { count: keys.length })
    state.pricesStale = true
    loadPrices()
  } catch (err) {
    const stale = err?.code === 'stale_diff' || /stale_diff|out of date/.test(String(err?.message))
    $('sync-body').insertAdjacentHTML('afterbegin', `<p class="status error">${esc(stale ? t('err.stalePrices') : t('err.applyPrices', { err: err?.message || err }))}</p>`)
    $('sync-apply').disabled = false
  }
}

function bindPricesAndNotes() {
  $('prices-btn').addEventListener('click', () => setPricesOpen($('prices-btn').getAttribute('aria-expanded') !== 'true'))
  $('prices-close').addEventListener('click', () => setPricesOpen(false))
  $('prices').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-price]')
    if (b) priceAction(b.dataset.price)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || $('prices-pop').hidden) return
    e.preventDefault()
    setPricesOpen(false)
  })
  document.addEventListener('pointerdown', (e) => {
    if ($('prices-pop').hidden) return
    if (!e.target.closest?.('#prices-pop, #prices-btn')) setPricesOpen(false)
  })
  $('note').addEventListener('click', (e) => {
    if (!e.target.closest('#note-ok')) return
    try { globalThis.localStorage?.setItem(NOTE_KEY, '1') } catch {}
    $('note').hidden = true
  })
  $('sync-dlg').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) $('sync-dlg').close?.()
  })
  $('sync-apply').addEventListener('click', applySync)
}

let settingsSnapshot = null
let settingsReadId = 0

async function openSettings() {
  const dlg = $('settings-dlg')
  const status = $('settings-status')
  const save = $('settings-save')
  status.textContent = ''
  save.disabled = true
  settingsSnapshot = null
  if ($('settings-tip')) $('settings-tip').hidden = true
  if (!dlg.open) dlg.showModal?.()
  const read = ++settingsReadId
  try {
    let all = null
    try { all = await host?.settings?.get?.() } catch {}
    const values = {}
    for (const key of SETTINGS_KEYS) {
      let value
      if (all && typeof all === 'object' && key in all) value = all[key]
      else {
        try { value = await host?.settings?.get?.(key) } catch { value = undefined }
      }
      values[key] = value === undefined || value === null ? SETTING_DEFAULTS[key] : String(value)
    }
    if (read !== settingsReadId) return
    if (!['1d', '7d', '30d', '90d', 'all'].includes(values.defaultRange)) values.defaultRange = SETTING_DEFAULTS.defaultRange
    settingsSnapshot = values
    for (const key of SETTINGS_KEYS) {
      const field = $('setting-' + key)
      if (field) field.value = values[key]
    }
    save.disabled = false
  } catch {
    if (read !== settingsReadId) return
    status.textContent = t('settings.loadFailed')
  }
}

async function saveSettings() {
  if (!settingsSnapshot) return
  const status = $('settings-status')
  const save = $('settings-save')
  const values = {}
  for (const key of SETTINGS_KEYS) values[key] = $('setting-' + key)?.value ?? SETTING_DEFAULTS[key]
  if (!host?.settings?.set) {
    status.textContent = t('settings.saveFailed', { err: 'settings unavailable' })
    return
  }
  save.disabled = true
  status.textContent = ''
  try {
    let changed = false
    for (const key of SETTINGS_KEYS) {
      if (values[key] === settingsSnapshot[key]) continue
      await host.settings.set(key, values[key])
      changed = true
    }
    settingsSnapshot = null
    $('settings-dlg').close?.()
    if (changed) refreshAfterSettingChange()
  } catch (err) {
    status.textContent = t('settings.saveFailed', { err: err?.message || err })
    save.disabled = false
  }
}

function bindSettings() {
  const close = () => {
    $('settings-tip').hidden = true
    $('settings-dlg').close?.()
  }
  $('settings-btn').addEventListener('click', openSettings)
  $('settings-close').addEventListener('click', close)
  $('settings-cancel').addEventListener('click', close)
  $('settings-save').addEventListener('click', saveSettings)
  $('settings-body').addEventListener('scroll', () => { $('settings-tip').hidden = true })
}

function onChanged(change) {
  if (change?.pricesChanged) state.pricesStale = true
  if (state.pricesStale && !$('prices-pop').hidden) loadPrices()
  if (state.view === 'session') {
    state.stale = true
    state.projectsStale = true
    if ($('session-picker').open) loadSessionChoices()
    return loadSessions()
  }
  sessionPicker.stale = true
  if (state.view === 'projects') {
    state.stale = true
    return loadProjects()
  }
  state.projectsStale = true
  if (state.pricesStale) loadPrices()
  if (defaultRangeWaiters && !state.report && !state.busy && !state.rangePicked) return
  return load()
}

function bindTooltip() {
  const tip = $('tip')
  const settingsTip = $('settings-tip')
  const hideAll = () => {
    tip.hidden = true
    settingsTip.hidden = true
  }
  const place = (el, clientX, clientY) => {
    const pad = 12
    const edge = 4
    const W = document.documentElement.clientWidth || window.innerWidth
    const H = document.documentElement.clientHeight || window.innerHeight
    el.style.maxWidth = `${Math.max(0, W - 2 * edge)}px`
    el.style.left = '0px'
    el.style.top = '0px'
    const { width, height } = el.getBoundingClientRect()
    const left = clientX + pad + width <= W - edge ? clientX + pad : clientX - pad - width
    const top = clientY + pad + height <= H - edge ? clientY + pad : clientY - pad - height
    el.style.left = `${Math.max(edge, Math.min(left, W - width - edge))}px`
    el.style.top = `${Math.max(edge, Math.min(top, H - height - edge))}px`
  }
  const showTipKey = (keyEl, clientX, clientY) => {
    const key = keyEl.getAttribute('data-tip-key')
    const text = t(key)
    if (text === key) return false
    tip.hidden = true
    settingsTip.textContent = text
    settingsTip.hidden = false
    place(settingsTip, clientX, clientY)
    return true
  }
  document.addEventListener('pointermove', (e) => {
    const keyEl = e.target.closest?.('[data-tip-key]')
    if (keyEl) {
      if (!showTipKey(keyEl, e.clientX, e.clientY)) settingsTip.hidden = true
      return
    }
    settingsTip.hidden = true
    const el = e.target.closest?.('[data-tip]')
    if (!el) { tip.hidden = true; return }
    let data
    try { data = JSON.parse(el.getAttribute('data-tip')) } catch { return }
    const fmt = (v) => (typeof v === 'number' ? `${compact(v)}${v >= 1000 ? ` (${v.toLocaleString()})` : ''}` : v)
    tip.innerHTML = `<b>${esc(data.title)}</b>` + data.rows.map(([k, v]) => `<div class="row"><span>${esc(k)}</span><span>${esc(fmt(v))}</span></div>`).join('') + (data.total !== undefined ? `<div class="row"><span>${esc(t('token.total'))}</span><span>${esc(fmt(data.total))}</span></div>` : '')
    tip.hidden = false
    place(tip, e.clientX, e.clientY)
  })
  document.addEventListener('focusin', (e) => {
    const keyEl = e.target.closest?.('[data-tip-key]')
    if (!keyEl) return
    const rect = keyEl.getBoundingClientRect?.() || { right: 0, bottom: 0 }
    if (!showTipKey(keyEl, rect.right, rect.bottom)) settingsTip.hidden = true
  })
  document.addEventListener('focusout', (e) => { if (e.target.closest?.('[data-tip-key]')) settingsTip.hidden = true })
  document.addEventListener('pointerleave', hideAll)
}

function bindRadioKeys(group) {
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    const items = [...group.querySelectorAll('button[role="radio"]')]
    const at = items.indexOf(document.activeElement)
    if (at < 0) return
    e.preventDefault()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
    items[next].focus()
    items[next].click()
  })
}

function syncRadioTabs() {
  for (const id of RADIO_GROUPS) {
    const items = [...$(id).querySelectorAll('button[role="radio"]')]
    const checked = items.find((b) => b.getAttribute('aria-checked') === 'true') || items[0]
    for (const b of items) b.tabIndex = b === checked ? 0 : -1
  }
}

function setView(mode) {
  if (state.view === mode) return
  state.view = mode
  $('session-panel').hidden = mode !== 'session'
  $('global-panel').hidden = mode !== 'global'
  $('projects-panel').hidden = mode !== 'projects'
  $('usage-toolbar').hidden = mode !== 'global'
  for (const option of $('dashboard-mode').querySelectorAll('button')) option.setAttribute('aria-checked', String(option.dataset.dashboardMode === mode))
  syncRadioTabs()
  if (mode === 'global') {
    if (state.report) renderControls(state.report, { scope: true })
    showGlobal()
  } else if (mode === 'projects') {
    syncProjectRangeButtons()
    showProjects()
  } else if (sessionPicker.stale) loadSessions()
  else if (sessionPicker.needsRender) renderSessionUsage()
  updateBusy()
}

function bindControls() {
  for (const id of RADIO_GROUPS) bindRadioKeys($(id))
  $('global-panel').hidden = true
  $('projects-panel').hidden = true
  $('usage-toolbar').hidden = true
  $('dashboard-mode').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-dashboard-mode]')
    if (!button) return
    setView(button.dataset.dashboardMode)
  })
  $('scope').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-scope]')
    if (!b || b.dataset.scope === state.scope) return
    state.scope = b.dataset.scope
    load()
  })
  $('hosts').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-host]')
    if (!b || b.dataset.host === state.host) return
    state.host = b.dataset.host
    load()
  })
  $('ov-providers').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-filter-provider]')
    if (!b) return
    state.provider = state.provider === b.dataset.filterProvider ? 'all' : b.dataset.filterProvider
    load()
  })
  $('ov-hosts').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-filter-host]')
    if (!b) return
    state.host = state.host === b.dataset.filterHost ? 'all' : b.dataset.filterHost
    load()
  })
  $('ranges').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-range]')
    if (!b) return
    state.rangePicked = true
    if (b.dataset.range === 'custom') {
      $('custom-range').hidden = false
      if (!$('start-date').value) $('start-date').value = state.startDate || state.report?.startDate || dayKey(localDay())
      if (!$('end-date').value) $('end-date').value = state.endDate || state.report?.endDate || dayKey(localDay())
      $('start-date').focus()
      return
    }
    $('custom-range').hidden = true
    $('date-error').hidden = true
    if (b.dataset.range === state.range) return
    state.range = b.dataset.range
    load()
  })
  $('date-apply').addEventListener('click', applyDates)
  for (const id of ['start-date', 'end-date']) {
    $(id).min = MIN_USAGE_DATE
    $(id).max = dayKey(localDay())
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      applyDates()
    })
  }
  $('project-ranges').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-range]')
    if (!b) return
    if (b.dataset.range === 'custom') {
      $('project-custom-range').hidden = false
      if (!$('project-start-date').value) $('project-start-date').value = state.projectStartDate || state.projects?.startDate || dayKey(localDay())
      if (!$('project-end-date').value) $('project-end-date').value = state.projectEndDate || state.projects?.endDate || dayKey(localDay())
      $('project-start-date').focus()
      return
    }
    $('project-custom-range').hidden = true
    $('project-date-error').hidden = true
    if (b.dataset.range === state.projectRange) return
    state.projectRange = b.dataset.range
    syncProjectRangeButtons()
    loadProjects()
  })
  $('project-date-apply').addEventListener('click', applyProjectDates)
  for (const id of ['project-start-date', 'project-end-date']) {
    $(id).min = MIN_USAGE_DATE
    $(id).max = dayKey(localDay())
    $(id).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      applyProjectDates()
    })
  }
  $('project-workspace').addEventListener('change', (e) => selectProjectWorkspace(e.target.value))
  $('project-workspaces').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-workspace-id]')
    if (!button) return
    selectProjectWorkspace(state.workspaceId === button.dataset.workspaceId ? 'all' : button.dataset.workspaceId)
  })
  $('model-search').addEventListener('input', (e) => {
    state.modelSearch = e.target.value
    if (state.report) renderModels(state.report)
  })
  $('models-all').addEventListener('click', () => {
    if (state.models === null) return
    state.models = null
    load()
  })
  $('models').addEventListener('change', (e) => {
    const model = e.target.dataset?.model
    if (!model) return
    const selected = new Set(state.models === null ? state.report?.models || (state.report?.byModel || []).map((m) => m.model) : state.models)
    if (e.target.checked) selected.add(model)
    else selected.delete(model)
    state.models = [...selected].sort()
    load()
  })
  $('rank-sort').addEventListener('change', (e) => {
    state.sort = e.target.value
    renderSection('ranking-section')
  })
  $('providers').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-provider]')
    if (!b || b.dataset.provider === state.provider) return
    state.provider = b.dataset.provider
    load()
  })
  $('trend-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-trend-mode]')
    if (!b || b.dataset.trendMode === state.trendMode) return
    state.trendMode = b.dataset.trendMode
    renderSection('trend-section')
    syncRadioTabs()
  })
  for (const id of Object.keys(sections)) {
    $(id).addEventListener('toggle', () => {
      if ($(id).open) renderSection(id)
    })
  }
  $('daily-toggles').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-trend-visible]')
    const key = button?.dataset.trendVisible
    if (!['tokens', 'cost'].includes(key)) return
    const other = key === 'tokens' ? 'cost' : 'tokens'
    if (trendVisibility[key] && !trendVisibility[other]) return
    trendVisibility[key] = !trendVisibility[key]
    renderSection('trend-section')
    $('daily-toggles').querySelector(`[data-trend-visible="${key}"]`)?.focus()
  })
  $('bd-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]')
    if (!b || b.dataset.mode === state.ranking) return
    state.ranking = b.dataset.mode
    renderSection('ranking-section')
    syncRadioTabs()
  })
  $('filters-btn').addEventListener('click', () => setMenu($('filters-pop').hidden))
  $('filters-done').addEventListener('click', () => setMenu(false))
  $('filters-reset').addEventListener('click', () => clearFilter('all'))
  $('chips').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-clear]')
    if (b) clearFilter(b.dataset.clear)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('filters-pop').hidden) {
      e.preventDefault()
      setMenu(false)
    }
  })
  document.addEventListener('pointerdown', (e) => {
    if ($('filters-pop').hidden) return
    if (!e.target.closest?.('.filters-wrap')) {
      $('filters-pop').hidden = true
      $('filters-btn').setAttribute('aria-expanded', 'false')
    }
  })
  $('cache').addEventListener('change', (e) => {
    state.cache = e.target.checked
    load()
  })
  $('refresh').addEventListener('click', () => {
    if (state.view === 'session') {
      state.stale = true
      return loadSessions(true)
    }
    sessionPicker.stale = true
    if (state.view === 'projects') {
      state.stale = true
      return loadProjects(true)
    }
    return load('usage.refresh')
  })
  $('lang-toggle')?.addEventListener('click', () => {
    toggleLocale()
    applyI18n()
    if (state.view === 'session') {
      renderSessionUsage()
      renderSessionPicker()
      state.needsRender = true
    } else if (state.view === 'projects') {
      sessionPicker.needsRender = true
      state.needsRender = true
      renderProjects()
    } else {
      sessionPicker.needsRender = true
      render()
    }
    renderPrices()
    if (!$('note').hidden) {
      $('note').hidden = true
      renderNote()
    }
    if (state.sync && $('sync-dlg')?.open) $('sync-body').innerHTML = syncBody(state.sync)
  })
  $('sources').addEventListener('click', (e) => toggleSource(e.target.closest?.('button[data-source-path]')))
  host?.plugin?.on?.('usage.focus', onFocusChanged)
  host?.plugin?.on?.('usage.changed', onChanged)
  // Theme colors are CSS variables. Only the charts use a measured SVG width.
  let timer = 0
  globalThis.addEventListener?.('resize', () => {
    positionMenu()
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (state.view === 'projects') {
        if (state.projects) renderProjects()
      } else resizeTrend()
    }, 120)
  })
}

function refreshAfterSettingChange() {
  readDefaultRange()
  state.projectsStale = true
  state.stale = true
  sessionPicker.stale = true
  if (state.view === 'projects') return loadProjects()
  if (state.view === 'session') {
    if ($('session-picker').open) loadSessionChoices()
    return loadSessions(true)
  }
  if (state.report) return load()
}

function onSettingChanged(change) {
  if (change?.key === 'defaultRange') return readDefaultRange()
  if (!['extraClaudeFolders', 'extraCodexFolders', 'sshHosts', 'disabledFolders'].includes(change?.key)) return
  refreshAfterSettingChange()
}

let linkStatusTimer = 0
function showExternalLinkStatus(message, inSettings = false) {
  if (inSettings) {
    const status = $('settings-status')
    if (status) status.textContent = message
    return
  }
  const el = $('external-link-status')
  if (!el) return
  el.textContent = message
  el.hidden = false
  clearTimeout(linkStatusTimer)
  linkStatusTimer = setTimeout(() => { el.hidden = true }, 6000)
}

async function openExternalUrl(url, inSettings = false) {
  if (!EXTERNAL_URLS.has(url)) return
  try {
    if (typeof host?.host?.call === 'function') {
      const result = await host.host.call('shell.openExternal', { url })
      if (result?.opened !== false) return
      return
    }
  } catch {
    // Fall back below when the host API is unavailable or denied.
  }
  try {
    if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
      await globalThis.navigator.clipboard.writeText(url)
      showExternalLinkStatus(t('links.copied', { url }), inSettings)
      return
    }
  } catch {}
  showExternalLinkStatus(t('links.openFailed', { url }), inSettings)
}

function bindExternalLinks() {
  document.addEventListener('click', (e) => {
    const button = e.target.closest?.('button[data-open-url]')
    if (!button) return
    const url = button.dataset?.openUrl
    if (!url) return
    openExternalUrl(url, Boolean($('settings-dlg')?.open))
  })
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  applyI18n()
  host?.settings?.onDidChange?.(onSettingChanged)
  bindControls()
  bindSessions()
  bindPricesAndNotes()
  bindSettings()
  bindExternalLinks()
  bindTooltip()
  loadSessions()
  updateBusy()
}
