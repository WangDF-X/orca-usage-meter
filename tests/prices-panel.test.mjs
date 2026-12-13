import test from 'node:test'
import assert from 'node:assert/strict'
import { priceLine, syncBody } from '../src/panel/prices.js'

test('price line shows the source, overrides and only the actions that apply', () => {
  const bundled = priceLine({ version: 'v', asOf: '2026-11-11', overlay: null, canUndo: false, overrides: null })
  assert.match(bundled, /bundled 2026-11-11/)
  assert.ok(!bundled.includes('data-price="undo"'))
  assert.ok(!bundled.includes('data-price="reset"'))
  const synced = priceLine({ version: 'v', asOf: '2026-11-11', overlay: { appliedAt: '2026-11-12T10:00:00Z', sources: ['litellm'] }, canUndo: true, overrides: { file: '/c/price-overrides.json', models: 2, aliases: 1, problems: ['overrides: bad rate'] } })
  assert.match(synced, /synced 2026-11-12/)
  assert.match(synced, /your overrides \(2 models, 1 alias\)/)
  assert.match(synced, /data-price="undo"/)
  assert.match(synced, /Overrides file: overrides: bad rate/)
})

test('sync rows keep ticks, and overridden rows cannot be ticked', () => {
  const html = syncBody({
    diffId: 'd1',
    sources: [{ name: 'litellm', ok: true, rows: 2 }, { name: 'models.dev', ok: false, error: 'timeout' }],
    rows: [
      { key: 'claude-opus-5-5.output', model: 'claude-opus-5-5', field: 'output', current: 20, litellm: 18, modelsdev: 18, status: 'agree', ticked: true },
      { key: 'claude-opus-5-5.input', model: 'claude-opus-5-5', field: 'input', current: 4, litellm: 5, modelsdev: null, status: 'overridden', ticked: false },
    ],
    impact: { beforeUsd: 10, afterUsd: 9 },
  })
  assert.match(html, /\$10\.00<\/strong> now → <strong>\$9\.00/)
  assert.match(html, /data-key="claude-opus-5-5\.output" checked/)
  assert.match(html, /data-key="claude-opus-5-5\.input" disabled/)
  assert.match(html, /models\.dev: timeout/)
})

test('Sync leaves out prices that already match and counts them', () => {
  const html = syncBody({
    diffId: 'd2',
    sources: [{ name: 'litellm', ok: true, rows: 3 }, { name: 'models.dev', ok: true, rows: 3 }],
    rows: [
      { key: 'm.input', model: 'm', field: 'input', current: 4, litellm: 4, modelsdev: 4, status: 'agree', ticked: true },
      { key: 'm.output', model: 'm', field: 'output', current: 20, litellm: 18, modelsdev: 19, status: 'disagree', ticked: false },
      { key: 'n.input', model: 'n', field: 'input', current: null, litellm: 1, modelsdev: 1, status: 'new', ticked: false },
    ],
  })
  assert.doesNotMatch(html, /data-key="m\.input"/)
  assert.match(html, /data-key="m\.output"/)
  assert.match(html, /data-key="n\.input"/)
  assert.match(html, /\$18<span class="muted small">models\.dev \$19/)
  assert.match(html, /1 more price matches what you use now/)
})
