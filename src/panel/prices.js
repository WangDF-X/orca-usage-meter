import { esc } from './charts.mjs'
import { t } from './i18n.js'

const SYNC_KEYS = new Set(['agree', 'disagree', 'single', 'flagged', 'new', 'removed', 'overridden'])
const FIELD_KEYS = new Set(['input', 'output', 'cacheRead', 'cacheWrite.5m', 'cacheWrite.1h', 'cacheWrite.default'])

function fieldLabel(field) {
  const whole = /^tier\.(\d+)$/.exec(field)
  if (whole) return t('field.tierWhole', { k: Number(whole[1]) / 1000 })
  const tier = /^tier\.(\d+)\.(.+)$/.exec(field)
  if (!tier) return FIELD_KEYS.has(field) ? t(`field.${field}`) : field
  const inner = FIELD_KEYS.has(tier[2]) ? t(`field.${tier[2]}`) : tier[2]
  return t('field.tierField', { field: inner, k: Number(tier[1]) / 1000 })
}

function usd(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—'
  const v = Number(n)
  if (v > 0 && v < 0.0001) return '<$0.0001'
  const text = v >= 1000 ? Math.round(v).toLocaleString('en-US') : v >= 0.995 || v === 0 ? v.toFixed(2) : v.toFixed(v < 0.01 ? 4 : 3)
  return `$${text}`
}

export function priceLine(status) {
  if (!status) return ''
  const from = status.overlay
    ? t('price.synced', { date: String(status.overlay.appliedAt || '').slice(0, 10), from: status.overlay.sources?.length ? t('price.syncedFrom', { sources: status.overlay.sources.join(' + ') }) : '' })
    : t('price.bundled', { date: status.asOf || '' })
  const o = status.overrides
  const mText = o ? t(o.models === 1 ? 'price.modelOne' : 'price.modelMany', { count: o.models }) : ''
  const aText = o?.aliases ? `, ${t(o.aliases === 1 ? 'price.aliasOne' : 'price.aliasMany', { count: o.aliases })}` : ''
  const own = o ? ` · <span title="${esc(o.file)}">+ ${esc(t('price.overrides', { models: mText, aliases: aText }))}</span>` : ''
  const problems = o?.problems?.length ? `<p class="warn">${esc(t('price.overridesProblems', { problems: o.problems.slice(0, 3).join('; '), ellipsis: o.problems.length > 3 ? '…' : '' }))}</p>` : ''
  const copy = `<span class="price-copy">${esc(from)}${own}</span>`
  const actions = `<span class="price-actions">${[
    `<button class="link-btn" data-price="sync">${esc(t('price.syncBtn'))}</button>`,
    status.canUndo ? `<button class="link-btn" data-price="undo">${esc(t('price.undoBtn'))}</button>` : '',
    status.overlay ? `<button class="link-btn" data-price="reset">${esc(t('price.resetBtn'))}</button>` : '',
  ].join('')}</span>`
  return `${copy}${actions}${problems}`
}

// A row whose sources give exactly the price in use changes nothing, so it is counted, not listed.
export function changedSyncRows(rows = []) {
  return rows.filter((r) => {
    const values = [r.litellm, r.modelsdev].filter((v) => v !== null && v !== undefined)
    return r.status === 'removed' || r.current === null || r.current === undefined || values.some((v) => Math.abs(v - r.current) > 1e-9)
  })
}

export function syncBody(result) {
  const sources = (result.sources || [])
    .map((s) => `<li class="${s.ok ? 'ok' : 'bad'}">${esc(s.name === 'litellm' ? 'LiteLLM' : s.name)}: ${s.ok ? esc(t('sync.sourceOk', { rows: s.rows })) : esc(s.error || t('sync.sourceFailed'))}</li>`)
    .join('')
  const all = result.rows || []
  const rows = changedSyncRows(all)
  const same = all.length - rows.length
  const impact = result.impact
    ? `<p class="impact">${t('sync.impact', { before: esc(usd(result.impact.beforeUsd)), after: esc(usd(result.impact.afterUsd)) })}</p>`
    : ''
  const fmt = (v) => (v === null || v === undefined ? '—' : `$${Number(v)}`)
  // The price a ticked row applies (LiteLLM's, else models.dev's); the other source's follows when it differs.
  const proposed = (r) => {
    if (r.status === 'removed') return esc(t('sync.remove'))
    const first = r.litellm ?? r.modelsdev
    const other = r.litellm !== null && r.litellm !== undefined && r.modelsdev !== null && r.modelsdev !== undefined && Math.abs(r.litellm - r.modelsdev) > 1e-9
      ? `<span class="muted small">models.dev ${esc(fmt(r.modelsdev))}</span>`
      : ''
    return `${esc(fmt(first))}${other}`
  }
  const table = rows.length
    ? `<div class="table-wrap"><table class="bd sync"><thead><tr><th></th><th>${esc(t('sync.colPrice'))}</th><th>${esc(t('sync.colNow'))}</th><th>${esc(t('sync.colNew'))}</th></tr></thead><tbody>${rows
        .map((r) => {
          const id = `sync-${esc(r.key)}`
          const disabled = r.status === 'overridden' ? ' disabled' : ''
          const field = fieldLabel(r.field)
          const statusText = SYNC_KEYS.has(r.status) ? t(`syncStatus.${r.status}`) : r.status
          return `<tr class="${esc(r.status)}"><td><input type="checkbox" id="${id}" data-key="${esc(r.key)}"${r.ticked ? ' checked' : ''}${disabled} aria-label="${esc(t('sync.applyAria', { model: r.model, field }))}"></td><td class="name"><label for="${id}">${esc(r.model)}</label><span class="sub">${esc(field)} <span class="chip-s ${esc(r.status)}">${esc(statusText)}</span></span></td><td>${esc(fmt(r.current))}</td><td class="new">${proposed(r)}</td></tr>`
        })
        .join('')}</tbody></table></div>`
    : `<p class="muted">${esc(t('sync.allMatch'))}</p>`
  const matching = same > 0 && rows.length ? `<p class="muted small">${esc(t(same === 1 ? 'sync.matchingOne' : 'sync.matchingMany', { count: same }))}</p>` : ''
  const note = rows.some((r) => r.status === 'flagged')
    ? `<p class="muted small">${esc(t('sync.flaggedNote'))}</p>`
    : ''
  return `${impact}<ul class="src-list">${sources}</ul>${table}${matching}${note}`
}
