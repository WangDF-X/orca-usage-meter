import test from 'node:test'
import assert from 'node:assert/strict'
import { usageCostTrend, dayTicks, areaTrend, segmentBar, smoothPath, stackedBars, calendarHeatmap, punchCard, donut, hBars, esc, levels } from '../src/panel/charts.mjs'
import { pixelBanner, pixelStatsBackground, paintScene, resample, skyFor } from '../src/panel/art.mjs'
import { getLocale, setLocale } from '../src/panel/i18n.js'

const day = (d, v) => ({ day: d, input: v, output: v / 2, cacheRead: v * 4, cacheWrite: v / 4, total: v * 5.75, costUsd: 0 })
const wellFormed = (s) => {
  assert.match(s, /^<svg [^>]*>/)
  assert.ok(s.endsWith('</svg>'))
  assert.ok(!/NaN|undefined|Infinity/.test(s), 'no NaN/undefined in markup')
}

test('combined trend shares dates and tooltips, with independent token and dollar axes', () => {
  const daily = [day('2026-11-01', 1000), day('2026-11-02', 2000)]
  daily[0].costUsd = 1
  daily[1].costUsd = 10
  const art = usageCostTrend(daily)
  wellFormed(art)
  assert.match(art, /class="token-area"/)
  assert.match(art, /class="cost-line"/)
  assert.match(art, /Cost · USD/)
  assert.match(art, /&quot;Tokens&quot;.*&quot;Cost&quot;/)
  assert.equal((art.match(/class="mark xhair"/g) || []).length, 2)
  assert.doesNotMatch(usageCostTrend(daily, { showCost: false }), /class="cost-line"/)
  assert.doesNotMatch(usageCostTrend(daily, { showTokens: false }), /class="token-area"/)
})

test('combined trend handles missing prices, zero values, a single day and empty history', () => {
  const daily = [1, null, 3, 4].map((costUsd, i) => ({ ...day(`2026-11-0${i + 1}`, 0), costUsd }))
  const art = usageCostTrend(daily)
  wellFormed(art)
  assert.equal((art.match(/class="cost-line"/g) || []).length, 2, 'the unknown-price gap separates the line')
  wellFormed(usageCostTrend([daily[0]]))
  wellFormed(usageCostTrend([]))
  const unknown = usageCostTrend([{ ...daily[0], costUsd: null }])
  assert.doesNotMatch(unknown, /class="cost-line"/)
  assert.match(unknown, /Unpriced|unpriced/)
})

test('trend and heatmap hover use two-decimal M tokens and include cost', () => {
  const daily = [{ day: '2026-12-01', total: 1234567, costUsd: 1.5, hasUnpriced: true }]
  assert.match(usageCostTrend(daily), /1\.23M/)
  const calendar = calendarHeatmap(daily)
  assert.match(calendar, /1\.23M/)
  assert.match(calendar, /\$1\.50\+/)
  assert.match(calendarHeatmap([{ ...daily[0], costUsd: null }]), /Unpriced|unpriced/)
})

test('heatmap labels the newest month immediately, even in the final incomplete week', () => {
  const locale = getLocale()
  setLocale('zh-CN')
  try {
    const dates = ['2026-11-29', '2026-11-30', '2026-12-01']
    const art = calendarHeatmap(dates.map((day) => ({ day, total: 1, costUsd: 0 })))
    assert.match(art, />12月<\/text>/)
    wellFormed(art)
    const nextYear = calendarHeatmap(['2026-12-31', '2027-01-01'].map((day) => ({ day, total: 0, costUsd: 0 })))
    assert.match(nextYear, />1月<\/text>/)
  } finally { setLocale(locale) }
})

test('statistics art is recomposed for the card dimensions without slicing a banner', () => {
  const report = { generatedAt: '2026-11-03T12:00:00Z', totals: { turns: 10 } }
  for (const [width, height] of [[360, 224], [360, 320], [720, 224], [240, 360]]) {
    const art = pixelStatsBackground(report, { width, height })
    wellFormed(art)
    assert.match(art, new RegExp(`viewBox="0 0 ${width / 4} ${height / 4}"`))
    assert.match(art, /preserveAspectRatio="none"/)
    assert.doesNotMatch(art, /slice/)
    assert.match(art, /banner-orca/)
    assert.notEqual(art, pixelBanner(report, { w: width / 4, h: height / 4 }))
  }
  assert.notEqual(
    pixelStatsBackground(report, { width: 360, height: 224 }),
    pixelStatsBackground(report, { width: 360, height: 320 }),
  )
})

test('statistics Orca uses curved anatomy with independently animated fins', () => {
  const art = pixelStatsBackground({}, { width: 360, height: 224 })
  const orca = art.slice(art.indexOf('class="banner-orca"'), art.indexOf('class="banner-wave-near"'))
  assert.match(orca, /scale\(0\.558\)/, 'about 223 CSS pixels wide in a 360px card')
  assert.match(orca, /class="orca-eye"/, 'a separate visible eye')
  assert.match(orca, /class="orca-tail"/)
  assert.match(orca, /class="orca-flipper"/)
  assert.match(orca, /class="orca-far-flipper"/)
  assert.match(orca, /class="orca-skin-beads"/)
  assert.ok([...orca.matchAll(/<path /g)].length >= 24, 'layered anatomy and highlights')
  assert.equal((orca.match(/class="orca-mist-drop"/g) || []).length, 22)
  assert.match(art, /--orca-depth:/)
  assert.match(art, /--orca-pivot:/)
  assert.equal((art.match(/class="orca-travel"/g) || []).length, 2, 'whale and surface ripple travel together')
  assert.match(art, /--swim-start:-[\d.]+px;--swim-end:[\d.]+px/)
  assert.match(art, /class="orca-breath"/)
  assert.match(art, /class="orca-surface-ripple"/)
  assert.ok(art.indexOf('class="orca-breath"') < art.indexOf('class="banner-wave-near"'), 'foreground water masks the diving whale and its breath')
  assert.ok(art.indexOf('class="orca-surface-ripple"') > art.indexOf('class="banner-wave-near"'), 'surface ripples sit on top of the water')
})

test('Orca gradients and clipping paths use separate IDs for the two scopes', () => {
  const session = pixelStatsBackground({}, { artId: 'session-banner' })
  const global = pixelStatsBackground({}, { artId: 'banner' })
  for (const [art, prefix] of [[session, 'session-banner'], [global, 'banner']]) {
    assert.match(art, new RegExp(`id="${prefix}-skin"`))
    const ids = new Set([...art.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))
    for (const reference of art.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.has(reference[1]), `unresolved SVG resource ${reference[1]}`)
  }
  assert.doesNotMatch(global, /url\(#session-banner-/)
})
test('statistics skies share the supplied local hour instead of report generation times', () => {
  const one = { generatedAt: '2026-11-03T01:00:00', totals: {} }
  const two = { ...one, generatedAt: '2026-11-03T18:00:00' }
  assert.equal(pixelStatsBackground(one, { skyHour: 19 }), pixelStatsBackground(two, { skyHour: 19 }))
  assert.notEqual(pixelStatsBackground(one, { skyHour: 12 }), pixelStatsBackground(one, { skyHour: 23 }))
})

test('esc escapes markup', () => {
  assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
})

test('stackedBars renders one mark per day with tooltips and handles empty', () => {
  const s = stackedBars([day('2026-10-28', 100), day('2026-10-29', 0), day('2026-10-30', 300)])
  wellFormed(s)
  assert.equal((s.match(/class="mark"/g) || []).length, 3)
  assert.match(s, /Oct 28/)
  assert.match(stackedBars([]), /No usage yet/)
  assert.match(stackedBars([day('2026-10-28', 0)]), /No usage yet/)
})

test('calendarHeatmap places every day and uses quantile levels', () => {
  const cal = Array.from({ length: 182 }, (_, i) => ({ day: new Date(2026, 4, 5 + i).toLocaleDateString('en-CA'), total: i % 3 ? i : 0 }))
  const s = calendarHeatmap(cal)
  wellFormed(s)
  assert.equal((s.match(/class="mark cell/g) || []).length, 182)
  assert.deepEqual(levels([0, 1, 2, 3, 4]), [0, 1, 2, 3, 4])
  assert.deepEqual(levels([0, 0]), [0, 0])
})

test('punchCard draws 168 cells', () => {
  const grid = Array.from({ length: 168 }, (_, i) => i % 5)
  const s = punchCard(grid)
  wellFormed(s)
  assert.equal((s.match(/<circle/g) || []).length, 168)
  assert.match(punchCard([]), /No usage yet/)
})

test('donut skips zero segments and escapes labels', () => {
  const s = donut([{ label: '<b>', value: 3, color: 'red' }, { label: 'b', value: 0, color: 'blue' }, { label: 'c', value: 1, color: 'green' }])
  wellFormed(s)
  assert.equal((s.match(/class="mark"/g) || []).length, 2)
  assert.ok(!s.includes('<b>'))
  wellFormed(donut([]))
})

test('hBars truncates long labels and escapes', () => {
  const s = hBars([{ label: 'a-very-long-model-name-that-overflows', value: 10 }, { label: '<x>', value: 0 }])
  wellFormed(s)
  assert.match(s, /…/)
  assert.ok(!s.includes('<x>'))
})

test('pixel banner is deterministic and follows the data', () => {
  const report = { generatedAt: new Date(2026, 10, 3, 22).toISOString(), range: '7d', daily: [1, 5, 2, 9, 3, 7, 4].map((v) => ({ total: v })), totals: { total: 100, output: 2, turns: 10 }, streak: { current: 3 }, today: { total: 4 }, peakDay: { total: 9 } }
  const a = pixelBanner(report)
  wellFormed(a)
  assert.equal(a, pixelBanner(report))
  const grid = paintScene(report)
  assert.equal(grid.length, 34)
  assert.equal(grid[0].length, 120)
  assert.ok(grid.every((row) => row.every((c) => /^#[0-9a-f]{6}$/.test(c))))
  wellFormed(pixelBanner({}))
  assert.deepEqual(resample([1, 2, 3, 4], 2), [3, 7])
  assert.equal(skyFor(12), 'day')
  assert.equal(skyFor(23), 'night')
})

test('areaTrend draws one smoothed line per provider with hover columns', () => {
  const mk = (p, vals) => ({ provider: p, daily: vals.map((v, i) => ({ day: `2026-10-2${i}`, total: v, costUsd: v / 10 })) })
  const s = areaTrend([mk('claude', [5, 9, 0, 3]), mk('codex', [1, 2, 8, 4])])
  wellFormed(s)
  assert.equal((s.match(/stroke-width="2"/g) || []).length, 2)
  assert.equal((s.match(/class="mark xhair"/g) || []).length, 4)
  assert.doesNotMatch(s, /text-anchor="start"/, 'daily labels are centred so short ranges keep even gaps')
  wellFormed(areaTrend([mk('claude', [1])]))
  assert.match(areaTrend([mk('claude', [0, 0])]), /No usage yet/)
  assert.match(areaTrend([mk('claude', [5, 9])], { metric: 'costUsd', fmt: (v) => '$' + v }), /\$/)
})

test('smoothPath never dips below the lowest point (monotone)', () => {
  const pts = [[0, 100], [10, 100], [20, 0], [30, 100]]
  const ys = [...smoothPath(pts).matchAll(/-?\d+\.\d/g)].map((m) => Number(m[0]))
  assert.ok(Math.max(...ys) <= 100.05)
})

test('segmentBar gives tiny segments a visible minimum width and skips zeros', () => {
  const s = segmentBar([{ label: 'a', value: 1, color: 'red' }, { label: 'b', value: 0, color: 'x' }, { label: 'c', value: 1e6, color: 'blue' }])
  wellFormed(s)
  assert.equal((s.match(/class="mark"/g) || []).length, 2)
  assert.match(s, /width="4\.0"/)
  wellFormed(segmentBar([]))
})

test('dayTicks labels every day when there is room and always keeps the latest', () => {
  assert.deepEqual(dayTicks(7, 120), [0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual(dayTicks(30, 10), [4, 9, 14, 19, 24, 29])
  assert.deepEqual(dayTicks(1, 300), [0])
})

test('stackedBars labels each of 7 days with its weekday', () => {
  const days = ['2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03']
  const s = stackedBars(days.map((d, i) => day(d, i + 1)), { width: 900 })
  for (const d of ['Oct 28', 'Oct 29', 'Oct 30', 'Oct 31', 'Nov 1', 'Nov 2', 'Nov 3']) assert.ok(s.includes(`>${d}<`), d)
  assert.match(s, />Tue</)
})
