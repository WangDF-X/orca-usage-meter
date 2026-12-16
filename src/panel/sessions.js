import { compact, donut, donutShare, esc, tokenLabel, PROVIDER_LABELS } from './charts.mjs'
import { getLocale, t } from './i18n.js'

const SESSION_STORAGE_KEY = 'usage-insights.selected-session'
const sessionPicker = {
  key: null, summary: null, pending: null, busy: false, error: false, stale: false, needsRender: false,
  host: null, project: null, machines: [], projects: [], choices: [],
  offset: 0, previousOffset: null, nextOffset: null, searching: false, searchError: false, focusFirst: false,
}
let sessionRead = 0
let choiceRead = 0
let sessionSearchTimer
let lastSessionHtml = ''
const deferredSessionBodies = new Map()

function sessionName(session) {
  return session.title || t('session.untitled')
}

function sessionHostLabel(host) {
  return !host || host === 'local' ? t('host.thisMachine') : String(host).replace(/^ssh:/, '')
}

function sessionProjectLabel(project) {
  return project || t('session.noProject')
}

function sessionKeyHost(key) {
  if (!key) return null
  try {
    const parts = JSON.parse(key)
    return Array.isArray(parts) && typeof parts[1] === 'string' ? parts[1] : null
  } catch {
    return null
  }
}

function sessionAge(latestAt) {
  if (!Number.isFinite(latestAt)) return ''
  const s = Math.max(0, Math.round((Date.now() - latestAt) / 1000))
  if (s < 60) return t('ago.justNow')
  if (s < 3600) return t('ago.min', { n: Math.round(s / 60) })
  if (s < 86400) return t('ago.hour', { n: Math.round(s / 3600) })
  return t('ago.day', { n: Math.round(s / 86400) })
}

function sessionContext({ provider, project, host, latestAt }, { location = false, when = false, showProject = true } = {}) {
  const agent = PROVIDER_LABELS[provider] || provider
  const parts = [`<span class="session-agent">${esc(agent)}</span>`]
  if (location) parts.push(`<span class="muted session-location">${esc(sessionHostLabel(host))} › ${esc(sessionProjectLabel(project))}</span>`)
  else if (project && showProject) parts.push(`<span class="muted">${esc(project)}</span>`)
  if (when) parts.push(`<span class="muted session-when">${esc(sessionAge(latestAt))}</span>`)
  return parts.join('')
}

function sessionSectionOpen(id) {
  return ($(id)?.open ?? true) ? ' open' : ''
}

// Keep section headings current, but build folded charts and long turn tables only on demand.
function sessionBody(id, render, open = true) {
  if ($(id)?.open ?? open) return render()
  deferredSessionBodies.set(id, render)
  return ''
}

function revealSessionBody({ target }) {
  if (!target.open || $('session-panel').hidden) return
  const render = deferredSessionBodies.get(target.id)
  if (!render) return
  deferredSessionBodies.delete(target.id)
  target.lastElementChild.innerHTML = render()
}

function renderSessionUsage() {
  sessionPicker.needsRender = $('session-panel').hidden
  if (sessionPicker.needsRender) return
  const { key, summary, pending, busy, error } = sessionPicker
  const loading = Boolean(key && !summary && busy)
  const pendingHost = pending?.host || sessionKeyHost(key)
  $('session-choose').textContent = t(key ? 'session.change' : 'session.choose')
  $('session-title').textContent = summary ? sessionName(summary) : loading && pending ? sessionName(pending) : t('session.title')
  const context = $('session-context')
  context.hidden = !summary
  context.innerHTML = summary ? sessionContext(summary) : ''
  $('session-loading').hidden = !loading
  if (loading) {
    const remote = Boolean(pendingHost && pendingHost !== 'local')
    $('session-loading-text').textContent = remote
      ? t('session.loadingRemote', { host: sessionHostLabel(pendingHost) })
      : t('session.loading')
  }
  $('session-status').hidden = loading || (Boolean(summary) && !error)
  $('session-status').textContent = t(error ? 'session.error' : !key ? 'session.hint' : busy ? 'session.loading' : 'session.unavailable')
  const el = $('session-summary')
  el.hidden = !summary
  $('session-kpis').hidden = !summary
  deferredSessionBodies.clear()
  if (!summary) {
    lastSessionHtml = ''
    el.innerHTML = ''
    return
  }
  const estimate = summary.costUsd === null ? '—' : money(summary.costUsd) + (summary.hasUnpriced ? '+' : '')
  const costHint = summary.costUsd === null ? ` title="${esc(t('session.unpriced'))}" aria-label="${esc(t('session.unpriced'))}"` : ''
  const exact = (n) => n.toLocaleString(getLocale())
  const tokenKpi = (label, value) => `<div><dt>${esc(label)}</dt><dd title="${esc(exact(value))}">${esc(compact(value))}</dd></div>`
  updateKpiRow('session-primary', `${tokenKpi(t('session.totalTokens'), summary.total)}
    <div><dt>${esc(t('tile.estCost'))}</dt><dd${costHint}>${esc(estimate)}</dd></div>`)
  updateKpiRow('session-secondary', ['input', 'output', 'cacheRead'].map((field) => tokenKpi(tokenLabel(field), summary[field])).join(''))
  fitUsageBackdrop('session-banner')
  const activity = summary.activity ? renderSessionActivity(summary.activity) : ''
  const modelsOpen = $('session-models')?.open ?? true
  const focused = document.activeElement?.id
  const models = () => summary.byModel.map(({ model, provider, total }) => {
    const label = esc(model || t('chart.unknown'))
    const badge = provider ? `<span class="session-model-provider">${esc(provider)}</span>` : ''
    return `<li><div class="session-model"><span class="session-model-name">${label}${badge}</span><strong title="${esc(exact(total))}">${esc(compact(total))}</strong></div></li>`
  }).join('')
  const html = `${renderContextUsage(summary.context)}
    <div class="session-insights">
    ${renderSessionPerformance(summary.performance)}
    ${activity}
    ${summary.byModel?.length ? `<details class="session-section session-section--models" id="session-models"${modelsOpen ? ' open' : ''}><summary id="session-model-toggle">${esc(t('session.modelRanking'))}</summary><ol class="session-models">${sessionBody('session-models', models)}</ol></details>` : ''}
    </div>`
  if (html === lastSessionHtml) return
  lastSessionHtml = html
  el.innerHTML = html
  if (['session-model-toggle', 'session-context-turn-toggle', 'session-context-toggle', 'session-performance-toggle', 'session-activity-toggle'].includes(focused)) $(focused)?.focus()
}

function renderContextMix(tokens, composition, estimated) {
  const title = t('session.contextMix')
  const segments = [
    { label: t('session.contextInstructions'), value: (composition?.startup ?? 0) + (composition?.injected ?? 0), color: 'var(--s4)' },
    { label: t('session.contextInstructionFiles'), value: composition?.instructionFiles, color: 'var(--s2)' },
    { label: t('session.contextMessages'), value: composition?.messages, color: 'var(--s3)' },
    { label: t('session.contextReplies'), value: composition?.replies, color: 'var(--s5)' },
    { label: t('session.contextHistory'), value: composition?.history, color: 'var(--s3)' },
    { label: t('session.contextToolResults'), value: composition?.tools, color: 'var(--s1)' },
    { label: t('session.contextTools'), value: composition?.tooling, color: 'var(--s1)' },
    { label: t('session.contextToolCatalog'), value: composition?.toolCatalog, color: 'var(--s7)' },
    { label: t('session.contextSummary'), value: composition?.compaction, color: 'var(--s6)' },
  ].filter(({ value }) => Number.isSafeInteger(value) && value > 0)
  const attributed = segments.reduce((sum, { value }) => sum + value, 0)
  const unknown = tokens - attributed
  if (!segments.length || unknown < 0) {
    return `<div class="session-context-composition"><h4>${esc(title)}</h4><p class="muted">${esc(t('session.noContextMix'))}</p></div>`
  }
  const legend = segments.map(({ color, label, value }) => `<li><span class="sw" style="background:${color}" aria-hidden="true"></span><span>${esc(label)}</span><span class="v" title="${esc(value.toLocaleString(getLocale()))}">${esc(compact(value))} · ${esc(donutShare(value, tokens))}</span></li>`).join('')
  const note = t('session.contextCoverageNote')
  const coverage = unknown > 0 ? t('session.contextCoverage', { share: donutShare(attributed, tokens), count: compact(unknown) }) : ''
  if (coverage) segments.push({ label: t('session.contextOther'), value: unknown, color: 'var(--muted)', note })
  return `<figure class="session-context-composition">
    <figcaption><h4>${esc(title)}</h4><span class="muted">${esc(t('session.contextEstimated'))}</span></figcaption>
    <div class="mix session-context-mix">
      <div class="session-context-ring">${donut(segments, { size: 116, thickness: 14, label: title, estimated })}</div>
      <ul class="legend legend-col">${legend}</ul>
    </div>
    ${coverage ? `<p class="session-context-coverage muted" title="${esc(note)}">${esc(coverage)}</p>` : ''}
  </figure>`
}

function renderContextUsage(context) {
  const heading = `<h3 id="session-context-heading">${esc(t('session.context'))}</h3>`
  if (!context) return `<details class="session-section session-section--context" id="session-context-section"${sessionSectionOpen('session-context-section')} aria-labelledby="session-context-heading"><summary id="session-context-toggle">${heading}</summary><div class="session-section-body"><p class="muted">${esc(t('session.noContext'))}</p></div></details>`
  const { latest: { tokens, limit, estimated }, turns, compactions, composition } = context
  const exact = (value) => value.toLocaleString(getLocale())
  const tokenValue = (value, approximate = false) => value === null ? '—' : `<span title="${esc(exact(value))}">${approximate ? '≈' : ''}${esc(compact(value))}</span>`
  const currentContext = `<span class="session-context-current" title="${esc(t('session.contextCurrent', { count: tokens == null ? '—' : exact(tokens) }))}">${estimated ? '≈' : ''}${tokens == null ? '—' : esc(compact(tokens))} Tokens</span>`
  const turnsOpen = $('session-context-turns')?.open
  const rows = () => [...turns].reverse().map(({ number, first, peak, firstEstimated, peakEstimated, compactions: count }) => `<tr>
      <th scope="row">${esc(t('session.contextTurn', { n: exact(number) }))}${count ? `<span class="session-context-marker">${esc(t('session.contextCompacted'))}${count > 1 ? ` ×${esc(exact(count))}` : ''}</span>` : ''}</th>
      <td>${tokenValue(first, firstEstimated)}</td><td>${tokenValue(peak, peakEstimated)}</td>
    </tr>`).join('')
  const table = () => `<table class="session-context-table"><thead><tr><th scope="col">${esc(t('session.contextTurnLabel'))}</th><th scope="col">${esc(t('session.contextFirst'))}</th><th scope="col">${esc(t('session.peakBucket'))}</th></tr></thead><tbody>${rows()}</tbody></table>`
  const body = () => `
    <dl class="session-context-reading">
      <dt>${esc(t('session.contextLatest'))}</dt>
      <dd><strong>${tokenValue(tokens, estimated)}</strong>${limit ? `<span class="muted"> / ${tokenValue(limit)}</span><span class="session-context-percent">${esc((tokens / limit).toLocaleString(getLocale(), { style: 'percent', maximumFractionDigits: 1 }))}</span>` : `<span class="muted"> Tokens</span>`}</dd>
    </dl>
    ${limit ? `<div class="session-context-bar" aria-hidden="true"><span style="width:${Math.min(100, 100 * tokens / limit)}%"></span></div>` : ''}
    ${renderContextMix(tokens, composition, estimated)}
    ${turns.length ? `<details class="session-context-details" id="session-context-turns"${turnsOpen ? ' open' : ''}><summary id="session-context-turn-toggle">${esc(t('session.contextTurns'))}</summary>
      <div>${sessionBody('session-context-turns', table, false)}</div>
    </details>` : ''}`
  return `<details class="session-section session-section--context" id="session-context-section"${sessionSectionOpen('session-context-section')} aria-labelledby="session-context-heading">
    <summary id="session-context-toggle">${heading}${currentContext}${compactions ? `<span class="session-section-meta muted">${esc(t('session.contextCompactions', { n: exact(compactions) }))}</span>` : ''}</summary>
    <div class="session-section-body">${sessionBody('session-context-section', body)}</div>
  </details>`
}

function renderSessionPerformance(performance) {
  const heading = `<h3 id="session-performance">${esc(t('session.performance'))}</h3>`
  const { first, duration, speed, kind, sampleCount } = performance ?? {}
  const number = (value, decimals) => value.toLocaleString(getLocale(), { maximumFractionDigits: decimals })
  const time = (ms) => ms >= 1000 ? t('session.seconds', { n: number(ms / 1000, 2) }) : t('session.millis', { n: number(ms, 0) })
  const item = (label, metric, format, hint = '') => `<div${hint ? ` title="${esc(hint)}"` : ''}><dt>${esc(t(label))}</dt><dd>${metric ? esc(format(metric.value)) : '—'}</dd></div>`
  const label = performance ? t('session.samples', { n: number(sampleCount, 0) }) : t('session.noPerformance')
  return `<details class="session-section session-section--performance" id="session-performance-section"${sessionSectionOpen('session-performance-section')} aria-labelledby="session-performance">
    <summary id="session-performance-toggle">${heading}<span class="session-section-meta muted">${esc(label)}</span></summary>
    <div class="session-section-body">
    ${performance ? sessionBody('session-performance-section', () => `<dl class="session-detail session-performance-grid">
      ${item('session.ttft', first, time)}
      ${item(kind === 'turn' ? 'session.turnTps' : 'session.generationTps', speed, (value) => t('session.tokPerSecond', { n: number(value, 1) }), kind === 'turn' ? t('session.turnTpsNote') : '')}
      ${item(kind === 'turn' ? 'session.turnDuration' : 'session.requestDuration', duration, time)}
    </dl>`) : ''}
    </div>
  </details>`
}

function renderSessionActivity({ unit, width, buckets }) {
  if (!buckets.length) return ''
  return `<details class="session-section session-section--activity" id="session-activity-section"${sessionSectionOpen('session-activity-section')} aria-labelledby="session-activity">
    <summary id="session-activity-toggle"><h3 id="session-activity">${esc(t('session.activity'))}</h3></summary>
    <div class="session-section-body">${sessionBody('session-activity-section', () => activityBody(unit, width, buckets))}</div>
  </details>`
}

function activityBody(unit, width, buckets) {
  const latest = buckets.at(-1)
  const peak = buckets.reduce((highest, bucket) => bucket.total > highest.total ? bucket : highest, latest)
  const time = (at) => unit === 'minute'
    ? new Date(at).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
    : prettyDay(at)
  const group = t(unit === 'minute' ? 'session.byMinute' : 'session.byDay', { n: width })
  const label = (bucket) => `${time(bucket.at)} · ${t('hero.tokensTitle', { count: bucket.total.toLocaleString(getLocale()) })}`
  const bars = buckets.map((bucket) => `<i${bucket === latest ? ' class="recent"' : ''} style="--height:${peak.total ? (100 * bucket.total / peak.total).toFixed(1) : 0}%" title="${esc(label(bucket))}"></i>`).join('')
  return `<div class="session-activity-bars" aria-hidden="true" title="${esc(group)}" style="--bars:${buckets.length}">${bars}</div>
    <div class="session-activity-row muted" aria-hidden="true"><span>${esc(time(buckets[0].at))}</span>${buckets.length > 1 ? `<span>${esc(time(latest.at))}</span>` : ''}</div>
    <dl class="session-activity-reading">
      <div><dt>${esc(t('session.latestBucket'))}</dt><dd>${esc(compact(latest.total))}</dd></div>
      <div title="${esc(t('session.peak', { time: time(peak.at), total: compact(peak.total) }))}"><dt>${esc(t('session.peakBucket'))}</dt><dd>${esc(compact(peak.total))}</dd></div>
    </dl>`
}

function renderSessionPath() {
  const { host, project } = sessionPicker
  const sep = '<span class="session-crumb-sep" aria-hidden="true">›</span>'
  const crumbs = []
  if (host === null) {
    crumbs.push(`<span class="session-crumb" aria-current="page">${esc(t('session.machines'))}</span>`)
  } else {
    crumbs.push(`<button type="button" class="session-crumb" data-session-crumb="machines">${esc(t('session.machines'))}</button>`)
    crumbs.push(sep)
    if (project === null) {
      crumbs.push(`<span class="session-crumb" aria-current="page">${esc(sessionHostLabel(host))}</span>`)
    } else {
      crumbs.push(`<button type="button" class="session-crumb" data-session-crumb="projects">${esc(sessionHostLabel(host))}</button>`)
      crumbs.push(sep)
      crumbs.push(`<span class="session-crumb" aria-current="page">${esc(sessionProjectLabel(project))}</span>`)
    }
  }
  $('session-path').innerHTML = crumbs.join('')
}

function sessionChoiceHtml(choice, { selectedKey, location = false, when = false, showProject = true }) {
  const open = choice.open ? `<span class="session-open-pill">${esc(t('session.openNow'))}</span>` : ''
  return `<button type="button" class="session-choice" data-session-key="${esc(choice.key)}" aria-pressed="${choice.key === selectedKey}">
    <span class="session-choice-head"><b class="session-name">${esc(sessionName(choice))}</b>${open}</span>
    <span class="session-context">${sessionContext(choice, { location, when, showProject })}</span>
  </button>`
}

function sessionCountText(count, one, many) {
  return t(count === 1 ? one : many, { count: count.toLocaleString(getLocale()) })
}

function renderSessionPicker() {
  if (!$('session-picker').open) return
  const picker = sessionPicker
  const { key, host, project, machines, projects, choices, previousOffset, nextOffset, searching, searchError } = picker
  const query = $('session-search').value.trim()
  const count = query ? choices.length : host === null ? machines.length : project === null ? projects.length : choices.length
  const msg = searchError ? 'session.error' : searching ? 'session.loading' : !count ? (query ? 'session.noMatches' : 'session.empty') : ''
  $('session-picker-status').hidden = !msg
  $('session-picker-status').textContent = msg ? t(msg) : ''
  const showRemoteHint = !searching && !query && host === null && !machines.some((machine) => machine.host && machine.host !== 'local')
  $('session-remote-hint').hidden = !showRemoteHint
  $('session-remote-hint').textContent = showRemoteHint ? t('remote.setupShort') : ''
  $('session-clear').hidden = !key
  const paging = Boolean(query) && !searching
  $('session-prev').hidden = !(paging && previousOffset !== null)
  $('session-next').hidden = !(paging && nextOffset !== null)
  $('session-prev').disabled = searching || previousOffset === null
  $('session-next').disabled = searching || nextOffset === null
  renderSessionPath()
  const results = $('session-results')
  const focused = document.activeElement?.dataset?.sessionKey
  let html = ''
  if (!searching && count) {
    if (query) {
      html = choices.map((choice) => sessionChoiceHtml(choice, { selectedKey: key, location: true, when: true })).join('')
    } else if (host === null) {
      html = machines.map((machine) => `<button type="button" class="session-choice session-choice--group" data-session-drill="machine" data-session-host="${esc(machine.host)}">
        <span class="session-group-copy">
          <b class="session-name">${esc(sessionHostLabel(machine.host))}</b>
          <span class="session-context">
            <span class="session-meta-pill">${esc(sessionCountText(machine.sessions, 'session.sessionCountOne', 'session.sessionCountMany'))}</span>
            <span class="muted">${esc(sessionCountText(machine.projects, 'session.projectCountOne', 'session.projectCountMany'))}</span>
            ${machine.open ? `<span class="muted">${esc(sessionCountText(machine.open, 'session.openCountOne', 'session.openCountMany'))}</span>` : ''}
            <span class="muted session-when">${esc(sessionAge(machine.latestAt))}</span>
          </span>
        </span>
        <span class="session-node-arrow" aria-hidden="true">›</span>
      </button>`).join('')
    } else if (project === null) {
      html = projects.map((group) => `<button type="button" class="session-choice session-choice--group" data-session-drill="project" data-session-project="${esc(group.project)}">
        <span class="session-group-copy">
          <b class="session-name">${esc(sessionProjectLabel(group.project))}</b>
          <span class="session-context">
            <span class="session-meta-pill">${esc(sessionCountText(group.sessions, 'session.sessionCountOne', 'session.sessionCountMany'))}</span>
            ${group.open ? `<span class="muted">${esc(sessionCountText(group.open, 'session.openCountOne', 'session.openCountMany'))}</span>` : ''}
            <span class="muted session-when">${esc(sessionAge(group.latestAt))}</span>
          </span>
        </span>
        <span class="session-node-arrow" aria-hidden="true">›</span>
      </button>`).join('')
    } else {
      html = choices.map((choice) => sessionChoiceHtml(choice, { selectedKey: key, when: true, showProject: false })).join('')
    }
  }
  results.innerHTML = html
  if (picker.focusFirst) {
    picker.focusFirst = false
    results.querySelector('button')?.focus?.()
  }
  if (focused) {
    const button = [...results.querySelectorAll('button')].find((el) => el.dataset.sessionKey === focused)
    const target = button || $('session-search')
    target.focus()
  }
}

async function loadSessions(refresh = false) {
  const { key } = sessionPicker
  if (sessionPicker.busy) {
    sessionPicker.stale = true
    return
  }
  sessionPicker.stale = false
  if (!key && !refresh) {
    if (sessionPicker.needsRender) renderSessionUsage()
    return
  }
  const read = ++sessionRead
  const input = refresh ? { refresh: true } : {}
  if (key) input.selected = key
  sessionPicker.busy = true
  sessionPicker.error = false
  updateBusy()
  if (!sessionPicker.summary) renderSessionUsage()
  try {
    const reply = await request('usage.sessions', input)
    if (read !== sessionRead || sessionPicker.stale) return
    sessionPicker.summary = reply.selected ?? null
  } catch {
    if (read === sessionRead) sessionPicker.error = true
  } finally {
    if (read === sessionRead) {
      sessionPicker.busy = false
      sessionPicker.pending = null
      updateBusy()
      if (!sessionPicker.stale) renderSessionUsage()
      else if (!$('session-panel').hidden) loadSessions()
    }
  }
}

// Search and paging only need labels, not another full analysis of the selected session.
async function loadSessionChoices() {
  if (!$('session-picker').open) return
  clearTimeout(sessionSearchTimer)
  const read = ++choiceRead
  const query = $('session-search').value.trim()
  const { host, project } = sessionPicker
  sessionPicker.searching = true
  sessionPicker.searchError = false
  renderSessionPicker()
  try {
    const input = query
      ? { query: $('session-search').value, offset: sessionPicker.offset }
      : host === null
        ? { query: '', offset: 0 }
        : project === null
          ? { query: '', host }
          : { query: '', host, project }
    const reply = await request('usage.sessions', input)
    if (read !== choiceRead) return
    if (query) {
      sessionPicker.choices = reply.choices ?? []
      sessionPicker.previousOffset = reply.previousOffset ?? null
      sessionPicker.nextOffset = reply.nextOffset ?? null
    } else if (host === null) {
      sessionPicker.machines = reply.machines ?? []
      sessionPicker.projects = []
      sessionPicker.choices = []
      sessionPicker.previousOffset = null
      sessionPicker.nextOffset = null
    } else if (project === null) {
      sessionPicker.projects = reply.projects ?? []
      sessionPicker.choices = []
      sessionPicker.previousOffset = null
      sessionPicker.nextOffset = null
    } else {
      sessionPicker.choices = reply.choices ?? []
      sessionPicker.previousOffset = reply.previousOffset ?? null
      sessionPicker.nextOffset = reply.nextOffset ?? null
    }
  } catch {
    if (read === choiceRead) sessionPicker.searchError = true
  } finally {
    if (read === choiceRead) {
      sessionPicker.searching = false
      renderSessionPicker()
    }
  }
}

function resetSessionPaging() {
  sessionPicker.offset = 0
  sessionPicker.previousOffset = null
  sessionPicker.nextOffset = null
}

function navigateSessionPicker(host, project) {
  clearTimeout(sessionSearchTimer)
  $('session-search').value = ''
  Object.assign(sessionPicker, {
    host, project, projects: [], choices: [], searching: false, searchError: false, focusFirst: true,
  })
  if (host === null) sessionPicker.machines = []
  resetSessionPaging()
  loadSessionChoices()
}

function sessionPickerButtonData(button) {
  return button?.dataset ?? null
}

function activateSessionPickerButton(button) {
  const data = sessionPickerButtonData(button)
  if (!data) return
  if (data.sessionKey) {
    selectSession(data.sessionKey)
  } else if (data.sessionDrill === 'machine' && typeof data.sessionHost === 'string') {
    navigateSessionPicker(data.sessionHost, null)
  } else if (data.sessionDrill === 'project' && sessionPicker.host !== null) {
    navigateSessionPicker(sessionPicker.host, data.sessionProject ?? '')
  }
}

function selectSession(key) {
  ++sessionRead
  clearTimeout(sessionSearchTimer)
  const pending = key ? sessionPicker.choices.find((choice) => choice.key === key) ?? null : null
  Object.assign(sessionPicker, { key, summary: null, pending, busy: false, error: false, stale: false })
  updateBusy()
  try {
    if (key) globalThis.localStorage?.setItem(SESSION_STORAGE_KEY, key)
    else globalThis.localStorage?.removeItem(SESSION_STORAGE_KEY)
  } catch {}
  $('session-picker').close()
  if (key) loadSessions()
  else renderSessionUsage()
}

function bindSessions() {
  $('session-summary').addEventListener('toggle', revealSessionBody, true)
  try { sessionPicker.key = globalThis.localStorage?.getItem(SESSION_STORAGE_KEY) || null } catch {}
  if (!sessionPicker.key) renderSessionUsage()
  const picker = $('session-picker')
  const search = $('session-search')
  $('session-choose').addEventListener('click', () => {
    search.value = ''
    Object.assign(sessionPicker, {
      host: null, project: null, machines: [], projects: [], choices: [], pending: null, searching: false, searchError: false, focusFirst: false,
    })
    resetSessionPaging()
    picker.showModal()
    search.focus()
    loadSessionChoices()
  })
  picker.addEventListener('close', () => {
    clearTimeout(sessionSearchTimer)
    ++choiceRead
    sessionPicker.searching = false
    $('session-choose').focus()
  })
  search.addEventListener('input', () => {
    clearTimeout(sessionSearchTimer)
    ++choiceRead
    resetSessionPaging()
    sessionPicker.choices = []
    Object.assign(sessionPicker, { searching: true, searchError: false })
    renderSessionPicker()
    sessionSearchTimer = setTimeout(loadSessionChoices, 140)
  })
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'Enter') return
    const first = $('session-results').querySelector('button')
    if (!first || sessionPicker.searching) return
    event.preventDefault()
    if (event.key === 'Enter') activateSessionPickerButton(first)
    else first.focus()
  })
  $('session-path').addEventListener('click', (event) => {
    const crumb = event.target.closest('button[data-session-crumb]')?.dataset.sessionCrumb
    if (crumb === 'machines') navigateSessionPicker(null, null)
    else if (crumb === 'projects' && sessionPicker.host !== null) navigateSessionPicker(sessionPicker.host, null)
  })
  $('session-results').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-session-key], button[data-session-drill]')
    if (button) activateSessionPickerButton(button)
  })
  $('session-clear').addEventListener('click', () => selectSession(null))
  for (const [button, field] of [['session-prev', 'previousOffset'], ['session-next', 'nextOffset']]) {
    $(button).addEventListener('click', () => {
      if (sessionPicker[field] === null || sessionPicker.searching) return
      sessionPicker.offset = sessionPicker[field]
      sessionPicker.choices = []
      $('session-results').scrollTop = 0
      search.focus()
      loadSessionChoices()
    })
  }
}
