// Generative animated Orca ocean pixel-art banner. Deterministic for a given report:
// rolling ocean wave crests follow the daily series, a cheerful pixel Orca breaches
// between the far and near waves, stars count the current streak, and the palette
// follows local time.

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]

const SKIES = {
  dawn: {
    top: '#5f6fd4',
    bottom: '#ffb693',
    cloud: '#fff1e8',
    cloudShade: '#f5cfd0',
    far: '#5278c2',
    near: '#2b559c',
    foam: '#ffe9df',
    glow: '#fff3ba',
    star: '#fff7d6',
    orca: '#17223b',
    orcaHi: '#344c7a',
    orcaWhite: '#ffffff',
  },
  day: {
    top: '#2e98f0',
    bottom: '#9ce6f5',
    cloud: '#ffffff',
    cloudShade: '#d5f0fa',
    far: '#2a85d6',
    near: '#1660b8',
    foam: '#e8fbff',
    glow: '#fff39e',
    star: '#ffffff',
    orca: '#142038',
    orcaHi: '#2f4c7a',
    orcaWhite: '#ffffff',
  },
  dusk: {
    top: '#47439e',
    bottom: '#ff8a6b',
    cloud: '#ffd8ca',
    cloudShade: '#e39fa5',
    far: '#3c5296',
    near: '#21346e',
    foam: '#ffdfd4',
    glow: '#ffe285',
    star: '#fff3c4',
    orca: '#141c33',
    orcaHi: '#324473',
    orcaWhite: '#fff9f5',
  },
  night: {
    top: '#132252',
    bottom: '#266387',
    cloud: '#2e4e78',
    cloudShade: '#1f3a61',
    far: '#1b4a78',
    near: '#103159',
    foam: '#7ef0e3',
    glow: '#fff4bd',
    star: '#e8f7ff',
    orca: '#0d1529',
    orcaHi: '#27406b',
    orcaWhite: '#f0f7ff',
  },
}

const ORCA_SPRITE = [
  '........BB........',
  '.......BBB........',
  '......BBBBB.......',
  '....BBBHBBBBBB....',
  '...BBBBBBBBBWBB...',
  '..BBBBBBBBBBWBBB..',
  '.BBB..BBBBWWWWWBB.',
  'BB.....BBBWWWWWB..',
  'B.......BB..WW....',
]

// Larger card-specific silhouette: swept dorsal fin, saddle patch, separate eye
// and eye patch, curved white belly, pectoral fin and a forked tail.
const STATS_ORCA_SPRITE = [
  '..................BB',
  '.................BBB',
  '................BBBB',
  '................BBBB',
  '...............BBBBBB',
  '............HHHBBBBBBBBBBB',
  '..........HHBBBBSSBBBBBBBBBBB',
  '.........HBBBBBSSSBBBBBWWWBBBBBB',
  '..BB....BBBBBBBBBBBBBBWWWWBBEBBB',
  '..BBB..BBBBBBBBBBBBBBBBWWWBBBBBBB',
  '...BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  '....BBBBBBBBBBBBWWWWWWWWWWWWWBBB',
  '...BBBBBBBBBWWWWWWWWWWWWWWWWBB',
  '..BBB..BBBBWWWWWWWWWGGGGGWWBB',
  '.BB.....BBBBWWWWWWBBBBGGGBB',
  '.........BBBBGGGGBBBBBBBB',
  '...........BBBB...BBBBB',
  '..................BBB',
].map((row) => row.padEnd(34, '.'))

const SPLASH_SPRITE = [
  '..S.......S..',
  'S...S...S...S',
  '.S.........S.',
]

const CLOUD_SPRITE = [
  '...CCCCC...',
  '.CCCCCCCCC.',
  'CCCCCCCCCCC',
  '.SSSSSSSSS.',
]

export function skyFor(hour) {
  if (hour >= 5 && hour < 8) return 'dawn'
  if (hour >= 8 && hour < 17) return 'day'
  if (hour >= 17 && hour < 20) return 'dusk'
  return 'night'
}

// Small seeded PRNG (mulberry32).
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hashString(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function mix(a, b, t) {
  const x = hexToRgb(a)
  const y = hexToRgb(b)
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
}

// Resample a series to n buckets by summing.
export function resample(values, n) {
  if (!values.length) return Array(n).fill(0)
  const out = Array(n).fill(0)
  values.forEach((v, i) => {
    out[Math.min(n - 1, Math.floor((i / values.length) * n))] += v
  })
  return out
}

function stamp(grid, sprite, x0, y0, palette, ox = 0) {
  const h = grid.length
  const w = grid[0].length
  for (let sy = 0; sy < sprite.length; sy++) {
    const row = sprite[sy]
    const y = y0 + sy
    if (y < 0 || y >= h) continue
    for (let sx = 0; sx < row.length; sx++) {
      const ch = row[sx]
      const color = palette[ch]
      if (!color) continue
      const x = x0 + sx - ox
      if (x >= 0 && x < w) grid[y][x] = color
    }
  }
}

function blankGrid(w, h) {
  return Array.from({ length: h }, () => Array(w).fill(null))
}

// Batch pixel runs by color. A wide card can otherwise have thousands of SVG
// children for the sky alone, all rebuilt when the report or card size changes.
function gridMarkup(grid, ox = 0, oy = 0) {
  const h = grid.length
  const w = grid[0].length
  const paths = new Map()
  for (let y = 0; y < h; y++) {
    let x = 0
    while (x < w) {
      const c = grid[y][x]
      if (!c) {
        x++
        continue
      }
      let run = 1
      while (x + run < w && grid[y][x + run] === c) run++
      paths.set(c, (paths.get(c) || '') + `M${x + ox} ${y + oy}h${run}v1h-${run}Z`)
      x += run
    }
  }
  return [...paths].map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join('')
}

function buildSceneData(report, { w = 120, h = 34, layout = 'banner', skyHour, waterline } = {}) {
  const stats = layout === 'stats'
  const water = Math.max(h * 0.46, Math.min(h - 4, waterline ?? h * 0.66))
  const generated = report?.generatedAt ? new Date(report.generatedAt) : new Date()
  const phase = skyFor(skyHour ?? generated.getHours())
  const sky = SKIES[phase]
  const daily = (report?.daily || []).map((d) => d.total || 0)
  const seed = hashString(`${report?.range || ''}:${daily.length}:${report?.totals?.turns || 0}`)
  const rand = rng(seed)
  const pad = 12

  // 1. Sky gradient grid (h x w).
  const skyGrid = blankGrid(w, h)
  const bands = [sky.top, mix(sky.top, sky.bottom, 0.34), mix(sky.top, sky.bottom, 0.68), sky.bottom]
  for (let y = 0; y < h; y++) {
    const t = (y / (h - 1)) * (bands.length - 1)
    const base = Math.floor(t)
    const frac = t - base
    for (let x = 0; x < w; x++) {
      const threshold = BAYER[(y % 4) * 4 + (x % 4)] / 16
      skyGrid[y][x] = bands[Math.min(bands.length - 1, base + (frac > threshold ? 1 : 0))]
    }
  }

  // 2. Stars (night/dusk/dawn).
  const streak = report?.streak?.current || 0
  const stars = []
  if (phase !== 'day') {
    const count = Math.min(36, 6 + streak * 2)
    for (let i = 0; i < count; i++) {
      stars.push({
        x: Math.floor((stats ? 0.58 + rand() * 0.4 : rand()) * w),
        y: Math.floor(rand() * (h * (stats ? 0.38 : 0.48))),
        color: i < streak ? sky.glow : mix(sky.star, sky.top, 0.42),
        group: i % 3,
      })
    }
  }

  // 3. Sun / crescent moon.
  const peak = report?.peakDay?.total || 0
  const todayShare = peak > 0 ? Math.min(1, (report?.today?.total || 0) / peak) : 0.35
  const cx = Math.floor(w * 0.87)
  const cy = stats ? Math.round(water * 0.22) : Math.floor(5 + (1 - todayShare) * 4)
  const celestial = []
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      if (dx * dx + dy * dy > 9) continue
      if (phase === 'night' && (dx - 2) * (dx - 2) + (dy + 1) * (dy + 1) <= 7) continue
      const x = cx + dx
      const y = cy + dy
      if (x >= 0 && x < w && y >= 0 && y < h) celestial.push([x, y])
    }
  }

  // 4. Clouds (day/dawn/dusk).
  const clouds = []
  if (phase !== 'night') {
    const count = Math.max(2, Math.min(4, Math.round(w / 55)))
    for (let i = 0; i < count; i++) {
      clouds.push({
        x: stats ? Math.round(w * (0.68 + i * 0.075)) : Math.floor((w * (0.24 + i * 0.24) + rand() * 8) % Math.max(16, w - 14)),
        y: stats ? Math.round(water * (0.32 + i * 0.08)) : 3 + Math.floor(rand() * 5),
        group: i % 3,
      })
    }
  }

  // 5. Distant ocean swell (padded on both sides for smooth horizontal sway).
  const farGrid = blankGrid(w + pad * 2, h)
  const farBase = Math.round(stats ? water * 0.7 : h * 0.64)
  const farPhase = rand() * Math.PI * 2
  const farHi = mix(sky.far, sky.foam, 0.22)
  for (let gx = 0; gx < w + pad * 2; gx++) {
    const x = gx - pad
    const wy = Math.round(farBase + Math.sin(x * 0.08 + farPhase) * 1.6)
    for (let y = Math.max(0, wy); y < h; y++) {
      farGrid[y][gx] = y === wy ? farHi : sky.far
    }
  }

  // 6. Foreground data-driven ocean wave (padded for smooth rolling sway).
  const waveBuckets = resample(daily, Math.max(8, Math.min(20, daily.length || 12)))
  const waveMax = Math.max(...waveBuckets, 0)
  const sampleWave = (x) => {
    const clamped = Math.max(0, Math.min(w - 1, x))
    const pos = (clamped / Math.max(1, w - 1)) * (waveBuckets.length - 1)
    const i = Math.floor(pos)
    const f = pos - i
    const a = waveBuckets[i] || 0
    const b = waveBuckets[Math.min(waveBuckets.length - 1, i + 1)] || 0
    const smooth = (1 - Math.cos(f * Math.PI)) / 2
    const val = a + (b - a) * smooth
    const norm = waveMax > 0 ? val / waveMax : 0.22
    const ripple = Math.sin(x * 0.22 + 0.8) * 1.15
    // Statistics cards need a calm lower ocean beneath the secondary readings,
    // rather than the tall, data-shaped crest composed for the old short banner.
    return stats
      ? Math.round(water + (0.4 - norm) * 2.6 - ripple * 0.5)
      : Math.round(h - 5 - norm * (h * 0.25) - ripple)
  }

  const nearGrid = blankGrid(w + pad * 2, h)
  const nearCrest = new Array(w)
  const deepWater = mix(sky.near, '#0a1c38', 0.28)
  for (let gx = 0; gx < w + pad * 2; gx++) {
    const x = gx - pad
    const wy = Math.max(Math.round(h * (stats ? 0.44 : 0.48)), Math.min(h - 3, sampleWave(x)))
    if (x >= 0 && x < w) nearCrest[x] = wy
    for (let y = wy; y < h; y++) {
      nearGrid[y][gx] = y === wy ? sky.foam : y > wy + 5 && (gx + y) % 3 === 0 ? deepWater : sky.near
    }
  }

  // 7. Playful pixel Orca breaching above the wave on the right side.
  const orcaSprite = stats ? STATS_ORCA_SPRITE : ORCA_SPRITE
  const orcaWidth = orcaSprite[0].length
  const orcaCenter = Math.round(orcaWidth / 2)
  const orcaX = Math.max(2, Math.min(w - orcaWidth - 3, Math.floor(w * (stats ? 0.68 : 0.66)) - (stats ? 8 : 0)))
  const crestAtOrca = nearCrest[Math.min(w - 1, orcaX + orcaCenter)] ?? Math.round(h * 0.72)
  const leap = stats ? Math.max(4, Math.round(h * 0.14)) : Math.round(2 + todayShare * 3)
  const orcaY = Math.max(4, crestAtOrca - (orcaSprite.length - 2) - leap)

  // 8. Wave crest sparkles.
  const sparkles = []
  for (let i = 0; i < Math.max(4, Math.floor(w / 24)); i++) {
    const sx = Math.floor(rand() * (w - 2)) + 1
    const sy = Math.max(2, (nearCrest[sx] ?? h - 6) - 1 - Math.floor(rand() * 2))
    if (Math.abs(sx - (orcaX + orcaCenter)) > orcaCenter) sparkles.push({ x: sx, y: sy, group: i % 2 })
  }

  return { w, h, pad, phase, sky, skyGrid, stars, celestial, clouds, farGrid, nearGrid, water, orcaSprite, orcaX, orcaY, crestAtOrca, sparkles }
}

// Builds the merged static pixel grid (array of rows of hex colors). Exported for tests.
export function paintScene(report, opts = {}) {
  const s = buildSceneData(report, opts)
  const { w, h, pad, sky } = s
  const grid = s.skyGrid.map((row) => row.slice())
  for (const st of s.stars) grid[st.y][st.x] = st.color
  for (const [x, y] of s.celestial) grid[y][x] = sky.glow
  const cloudPalette = { C: sky.cloud, S: sky.cloudShade }
  for (const cl of s.clouds) stamp(grid, CLOUD_SPRITE, cl.x, cl.y, cloudPalette)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = s.farGrid[y][x + pad]
      if (c) grid[y][x] = c
    }
  }
  stamp(grid, s.orcaSprite, s.orcaX, s.orcaY, orcaPalette(sky))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = s.nearGrid[y][x + pad]
      if (c) grid[y][x] = c
    }
  }
  stamp(grid, SPLASH_SPRITE, s.orcaX + 2, Math.max(2, s.crestAtOrca - 3), { S: sky.foam })
  for (const sp of s.sparkles) grid[sp.y][sp.x] = sky.foam
  return grid
}

function spriteMarkup(sprite, x0, y0, palette) {
  const grid = blankGrid(sprite[0].length, sprite.length)
  stamp(grid, sprite, 0, 0, palette)
  return gridMarkup(grid, x0, y0)
}

function orcaPalette(sky) {
  return { B: sky.orca, H: sky.orcaHi, W: sky.orcaWhite, E: '#c6ecff', S: mix(sky.orcaHi, '#bdd0df', 0.45), G: mix(sky.orcaWhite, sky.orcaHi, 0.26) }
}

function orcaPlacement({ w, water }, artId = 'orca') {
  const scale = Math.min(w * 0.62, 74, water * 1.6) / 100
  const x = Math.max(2, Math.min(w - 100 * scale - 3, w * 0.72 - 50 * scale))
  const y = water - 44 * scale
  const id = String(artId).replace(/[^a-zA-Z0-9_-]/g, '')
  return { id, w, scale, x, y, water }
}

function orcaTravel({ w, x, scale }, content) {
  // Both ends are fully off-screen so restarting never teleports a visible whale.
  return `<g class="orca-travel" style="--swim-start:${(-x - 100 * scale - 8).toFixed(2)}px;--swim-end:${(w - x + 8).toFixed(2)}px">${content}</g>`
}

// The blowhole is the local origin. The short jet collapses first; the lighter
// vapor and the heavier drops then take separate paths back towards the wake.
function orcaBreath(id, sky) {
  const mist = Array.from({ length: 22 }, (_, i) => {
    const dx = Math.sin(i * 2.4) * (7 + i % 8) - 6
    const dy = -35 + (i * 7 % 13) + Math.abs(dx + 6) * 0.48
    const r = 0.27 + i % 4 * 0.12
    return `<ellipse class="orca-mist-drop" rx="${r.toFixed(2)}" ry="${(r * 1.4).toFixed(2)}" style="--dx:${dx.toFixed(1)}px;--dy:${dy.toFixed(1)}px;animation-delay:${(i % 6 * 0.065).toFixed(3)}s"/>`
  }).join('')
  return `<g transform="translate(76 23)" fill="${sky.orcaWhite}">
    <ellipse rx="1.95" ry=".67" fill="#051022"/>
    <path d="M-1.9-.2Q-.3-1.4 1.8 0" fill="none" stroke="${sky.foam}" stroke-width=".36" stroke-opacity=".65"/>
    <g class="orca-breath">
      <g class="orca-jet" fill="url(#${id}-spray)">
        <path d="M-.8 0C-.6-13-7-21-17-26C-8-25-2-20 0-14C.4-20 3-24 10-27C3-21 .7-11 .7 0Z"/>
        <path d="M-.4 0Q-1-23-10-30Q2-26 .45 0Z" opacity=".8"/>
        <path d="M0 0Q-.4-13-5-19M0-5Q1-18 6-21" fill="none" stroke="${sky.foam}" stroke-width=".45" stroke-linecap="round" opacity=".8"/>
      </g>
      <g class="orca-vapor" fill="url(#${id}-vapor)">
        <ellipse cx="-5" cy="-21" rx="11" ry="10"/>
        <ellipse cx="-13" cy="-25" rx="8.5" ry="6"/>
        <ellipse cx="3" cy="-24" rx="8" ry="7"/>
        <ellipse cx="-6" cy="-29" rx="6.5" ry="5"/>
      </g>
      ${mist}
    </g>
  </g>`
}

// Flex the tail stock continuously into the back. The two poses share their
// head and shoulder control points, keeping the face and breath steady.
function orcaBody(tail) {
  return `M14 ${38 + tail}C25 ${37 + tail} 33 ${28 + tail / 3} 46 24C56 20.8 67 20.5 78 22.5C89 24.4 97.4 28.7 99.45 35.7C101.5 42.6 96.2 47.2 87.5 50C74 54.5 58 54 45 49C32 ${44 + tail / 3} 25 ${43 + tail} 14 ${42 + tail}Q11 ${40 + tail} 14 ${38 + tail}Z`
}

function swimmingOrca({ scale, x, y, id }, sky) {
  const rim = mix(sky.foam, sky.orcaWhite, 0.45)
  return `<g class="banner-orca" shape-rendering="geometricPrecision" style="--orca-unit:${scale.toFixed(3)}px;--orca-depth:${(44 * scale).toFixed(2)}px;--orca-pivot:${(x + 65 * scale).toFixed(2)}px ${(y + 38 * scale).toFixed(2)}px">
    <defs>
      <linearGradient id="${id}-skin" x1="0" y1="0" x2=".09" y2="1">
        <stop stop-color="${mix(sky.orcaHi, sky.bottom, .52)}"/><stop offset=".21" stop-color="${sky.orca}"/><stop offset=".6" stop-color="#040c1a"/><stop offset="1" stop-color="${mix(sky.orcaHi, sky.far, .45)}"/>
      </linearGradient>
      <linearGradient id="${id}-ivory" x1=".5" y1="0" x2=".4" y2="1">
        <stop stop-color="#fff"/><stop offset=".42" stop-color="${sky.orcaWhite}"/><stop offset=".8" stop-color="${mix(rim, sky.far, .27)}"/><stop offset="1" stop-color="${mix(rim, sky.far, .62)}"/>
      </linearGradient>
      <linearGradient id="${id}-fin" x1="0" y1="1" x2=".75" y2=".1">
        <stop stop-color="${mix(sky.orcaHi, sky.far, .5)}"/><stop offset=".32" stop-color="#060e1d"/><stop offset=".77" stop-color="${sky.orca}"/><stop offset="1" stop-color="${mix(sky.orcaHi, rim, .22)}"/>
      </linearGradient>
      <radialGradient id="${id}-sheen" cx=".57" cy=".08" r=".64">
        <stop stop-color="${rim}" stop-opacity=".56"/><stop offset=".52" stop-color="#75b9e6" stop-opacity=".16"/><stop offset="1" stop-color="#75b9e6" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="${id}-spray" x1="0" y1="1" x2="0" y2="0">
        <stop stop-color="#fff"/><stop offset=".54" stop-color="${rim}" stop-opacity=".68"/><stop offset="1" stop-color="${rim}" stop-opacity="0"/>
      </linearGradient>
      <radialGradient id="${id}-vapor">
        <stop stop-color="${sky.orcaWhite}" stop-opacity=".65"/><stop offset="1" stop-color="${rim}" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="${id}-body-clip">
        <path class="orca-spine" d="${orcaBody(0)}" style="--down:path('${orcaBody(6)}');--up:path('${orcaBody(-6)}')"/>
      </clipPath>
    </defs>
    <g transform="translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${scale.toFixed(3)})">
      ${orcaAnatomy(id, sky, rim)}
    </g>
  </g>`
}

function orcaAnatomy(id, sky, rim) {
  return `<g class="orca-stroke" stroke-linecap="round" stroke-linejoin="round">
      <path class="orca-far-flipper" d="M70 45C77 46 79 53 79.5 58.3C79.7 61 76.5 60.3 73 58.4C69.3 56.5 66 52 65 48Z" fill="url(#${id}-fin)"/>
      <g class="orca-tail">
        <g class="orca-flukes">
          <path d="M18 38.3C13 38.2 11.2 30.5 4.2 29.4Q2.7 29.2 3.6 30.6C6 34.4 4.1 37.3 8.2 40C4.8 40.7 3.7 44.3 .6 46.3Q-.8 47.2 .9 47.7C6.7 49.5 13.7 45.5 18 41.5Z" fill="url(#${id}-fin)" stroke="${sky.orcaHi}" stroke-width=".45"/>
          <path d="M4.2 30C9.9 31.4 10.9 37 16 38.7C10.6 38.7 9.1 32.7 4.2 30Z" fill="${rim}" opacity=".58"/>
          <path d="M1.3 47C7.4 45.1 8.5 41 15 40.6C9.6 42.7 8.4 47.1 1.3 47Z" fill="${sky.orcaHi}"/>
          <path d="M2 46.7Q5 45.7 7 43.6" fill="none" stroke="${rim}" stroke-width=".36" opacity=".65"/>
        </g>
      </g>
      <path d="M39 27C47 22 47.5 11 44.7 3.1C44.3 1.7 45.7 1.4 47 2.4C54.5 8 56.8 19.1 65 22.7Z" fill="url(#${id}-fin)"/>
      <path d="M45.3 2.4C52 6.6 55 18.4 62.3 21.5C55.5 20.7 52 8.1 45.3 2.4Z" fill="${rim}" opacity=".7"/>
      <path d="M46 5C48 12 47.2 18.6 44.8 22.2" fill="none" stroke="${rim}" stroke-width=".44" opacity=".36"/>
      <g clip-path="url(#${id}-body-clip)">
        <rect x="12" y="21" width="89" height="33" fill="url(#${id}-skin)"/>
        <rect x="12" y="21" width="89" height="33" fill="url(#${id}-sheen)"/>
        <path d="M18 54C29 45 48 43 36 36.8C47.6 35.9 52.4 44.6 62.5 45.2C71.5 45.8 76.3 42.4 83 40.1C89 42 95.7 41.1 100 37.4L101 54Z" fill="url(#${id}-ivory)"/>
        <path d="M34 45C52 47.4 54 52.9 72 51C89 49.3 96 46.3 100 41Q86 59 46 52Z" fill="${sky.far}" opacity=".18"/>
        <path d="M74 44C85 42 93.5 45.5 99 39.7C94 47 83 43 74 44Z" fill="#fff" opacity=".72"/>
        <path d="M33.5 32.8Q40 25.6 51.8 24.8C47 26.1 45 29.6 44.4 32.5Q40.2 29.6 33.5 32.8Z" fill="${mix(sky.orcaHi, rim, .56)}" opacity=".75"/>
        <path d="M36 31.2Q41 27 46 26.5Q40 28.4 36 31.2Z" fill="${rim}" opacity=".56"/>
        <path d="M66.4 29.9C70.3 26.9 77.9 27.6 82.5 31.6C85.4 34.2 82 36.5 77.2 36.1C72.8 35.8 68.3 33.1 66.4 29.9Z" fill="url(#${id}-ivory)"/>
        <path d="M68.4 29.7Q74 27.2 80.1 31" fill="none" stroke="#fff" stroke-width=".65"/>
        <path d="M32 31C46.7 19.8 70.5 17.4 88 24.8C95 27.8 98 30.6 99.5 35.8C96.4 30.2 90.8 27.5 84 25.7C67 20.8 50 22.5 32 31Z" fill="${rim}" opacity=".52"/>
        <g class="orca-glint" fill="${sky.orcaWhite}">
          <path d="M41 27.5Q54 21 68 23.5Q54 23.4 41 27.5Z"/>
          <path d="M78.8 25.3Q89 26 94.1 31.1Q88.6 27.8 78.8 25.3Z"/>
          <path d="M54 25Q58 24.1 61 24.5Q57.3 24.6 54 25Z"/>
        </g>
        <path d="M82.4 40C87.5 43.5 96.1 41.4 99.8 37.6" fill="none" stroke="#051329" stroke-width=".95"/>
        <path d="M82 40.8Q82.7 39.4 84.2 39.7" fill="none" stroke="#527897" stroke-width=".38"/>
        <path d="M93.9 30.5Q98.2 34.1 98.2 36.5" fill="none" stroke="${rim}" stroke-width=".55" opacity=".68"/>
        <path d="M49 49Q57 37 69.2 41.3Q70.2 49 60 54Z" fill="#092239" opacity=".32"/>
      </g>
      <g class="orca-flipper">
        <path d="M69.5 41.7C71.8 46 64.5 56.8 55 58.6C49.8 59.6 48.5 57.2 50.3 54.3C54.5 47.5 52 42.8 59 40.4C63 39 67.8 39.8 69.5 41.7Z" fill="url(#${id}-fin)"/>
        <path d="M54 48C55 39 64 38.5 68.7 41.1C63.6 39.7 57 41.2 54 48Z" fill="${rim}" opacity=".4"/>
        <path d="M53.3 55.6Q58.9 44 64.7 43Q59 46.3 53.3 55.6Z" fill="${sky.orcaHi}" opacity=".62"/>
        <path d="M52 57.3C58 57 63 53 66.5 47.7" fill="none" stroke="${rim}" stroke-width=".6" opacity=".4"/>
      </g>
      <path d="M85 34.4Q87.8 32.6 90.5 35.3" fill="none" stroke="#6996af" stroke-width=".43" opacity=".76"/>
      <g class="orca-eye-blink">
        <ellipse class="orca-eye" cx="87.8" cy="36.2" rx="1.94" ry="1.66" fill="#010812" stroke="#527d9e" stroke-width=".38"/>
        <path d="M86.6 36.5Q87.6 38 89.2 36.5Q88 38.6 86.6 36.5Z" fill="#7ec9dd"/>
        <circle cx="88.35" cy="35.6" r=".61" fill="white"/>
        <circle cx="87" cy="36.55" r=".24" fill="${rim}"/>
      </g>
      <g class="orca-skin-beads" fill="${rim}">
        <ellipse cx="58" cy="26" rx=".88" ry=".34"/><circle cx="60" cy="25.6" r=".27"/>
        <ellipse cx="71" cy="23.9" rx=".82" ry=".32"/><circle cx="84" cy="27.1" r=".42"/>
        <ellipse cx="94.4" cy="33.1" rx=".35" ry=".64" transform="rotate(-35 94.4 33.1)"/>
      </g>
      ${orcaBreath(id, sky)}
    </g>`
}

function surfaceRipple({ x, water, scale, id }, sky) {
  return `<g transform="translate(${x.toFixed(2)} ${water.toFixed(2)}) scale(${scale.toFixed(3)})" shape-rendering="geometricPrecision">
    <g class="orca-bubbles" fill="none" stroke="${sky.foam}" stroke-width=".34">
      <g class="orca-bubble-stream">
        <circle cx="31" cy="10" r="1.1"/><circle cx="24" cy="7" r=".48"/><circle cx="36" cy="14" r=".6"/>
        <circle cx="15" cy="12" r=".85"/><circle cx="11" cy="8" r=".4"/>
      </g>
      <g class="orca-bubble-stream" style="animation-delay:-1.4s">
        <circle cx="50" cy="14" r=".93"/><circle cx="42" cy="9" r=".58"/><circle cx="33" cy="15" r=".35"/>
      </g>
    </g>
    <g class="orca-surface-ripple" fill="none" stroke="${sky.foam}" stroke-linecap="round" stroke-width=".55">
      <ellipse cx="62" cy="3" rx="51" ry="6" fill="url(#${id}-vapor)" stroke="none" opacity=".46"/>
      <path class="orca-bow" d="M69 3C89 3 95-2 100-2.4Q104-2.6 107 1Q104-.9 100.5-.5C93.5 2.6 82 4.8 69 3Z" fill="${sky.foam}" stroke="none"/>
      <path d="M45 2Q37-2 26 0T4 .5M23 2Q10 4-10 1" opacity=".85"/>
      <path d="M19 3Q33 5 44 4M52 4Q63 5 72 4M82 4Q103 2 108 0" stroke="${sky.orcaWhite}" opacity=".85"/>
      <g class="orca-wake">
        <path d="M-18 1Q-2 5 16 4M9 6Q27 9 53 7M59 7Q77 7 83 5"/>
        <path d="M-23 4L-14 5M-8 6Q0 7 5 7M24 9Q34 10 43 9" opacity=".55"/>
        <path d="M-4 1Q9 1 17-.8Q22-2 32 2Q17 .5-4 1Z" stroke="none" fill="${sky.orcaWhite}"/>
      </g>
      <g class="orca-wash" stroke-width=".48">
        <path d="M9 0C-8 4 21 10 48 10M55 10C93 11 125 2 96-2"/>
        <path d="M-1 0C-23 6 9 12 34 13M71 13Q108 10 114 4" opacity=".54"/>
      </g>
      <g transform="translate(96 0)" fill="${sky.orcaWhite}" stroke="none">
        <g class="orca-splash">
          <path d="M-9 2C-3 .5 0-8 6-6.8Q2-5.9 1-2Q5-5 9-3Q5-4 2 0L0 1Z"/>
          <ellipse cx="2.6" cy="-9" rx=".48" ry=".88"/><circle cx="8" cy="-7.4" r=".75"/>
          <circle cx="11" cy="-4" r=".48"/><circle cx="-1" cy="-6" r=".56"/>
        </g>
      </g>
      <g transform="translate(14 1)" fill="${sky.foam}" stroke="none">
        <g class="orca-tail-spray">
          <path d="M14 1C4 0-2-5-10-4Q-4-4-2-1Q-7-3-15 0C-2-2 6 3 14 1Z"/>
          <ellipse cx="-9" cy="-6" rx=".56" ry=".82"/><circle cx="-13" cy="-3.6" r=".65"/>
          <circle cx="-17" cy="-2.2" r=".56"/><circle cx="-4" cy="-7.3" r=".34"/>
        </g>
      </g>
    </g>
  </g>`
}

// Layered animated pixel-art SVG: gentle drifting clouds, twinkling stars, parallax
// ocean waves and a playfully breaching pixel Orca with splash droplets.
export function pixelBanner(report, opts = {}) {
  const s = buildSceneData(report, opts)
  const { w, h, pad, sky } = s
  const orca = opts.layout === 'stats' ? orcaPlacement(s, opts.artId) : null

  let body = `<g class="banner-sky">${gridMarkup(s.skyGrid)}</g>`

  if (s.stars.length) {
    for (let g = 0; g < 3; g++) {
      const rects = s.stars
        .filter((st) => st.group === g)
        .map((st) => `<rect x="${st.x}" y="${st.y}" width="1" height="1" fill="${st.color}"/>`)
        .join('')
      if (rects) body += `<g class="banner-stars banner-stars-${g}">${rects}</g>`
    }
  }

  if (s.celestial.length) {
    const rects = s.celestial.map(([x, y]) => `<rect x="${x}" y="${y}" width="1" height="1" fill="${sky.glow}"/>`).join('')
    body += `<g class="banner-celestial">${rects}</g>`
  }

  if (s.clouds.length) {
    const cloudPalette = { C: sky.cloud, S: sky.cloudShade }
    s.clouds.forEach((cl, i) => {
      body += `<g class="banner-cloud banner-cloud-${i % 3}">${spriteMarkup(CLOUD_SPRITE, cl.x, cl.y, cloudPalette)}</g>`
    })
  }

  body += `<g class="banner-wave-far">${gridMarkup(s.farGrid, -pad, 0)}</g>`
  const near = gridMarkup(s.nearGrid, -pad, 0)
  if (orca) {
    // Let the submerged silhouette show through the crest and fade with depth.
    body += orcaTravel(orca, swimmingOrca(orca, sky))
    body += `<g class="banner-wave-near">
      <linearGradient id="${orca.id}-depth" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${s.water}" y2="${s.water + 34 * orca.scale}">
        <stop stop-color="${sky.near}" stop-opacity="0"/><stop offset="1" stop-color="${sky.near}" stop-opacity=".82"/>
      </linearGradient>
      <g opacity=".57">${near}</g>
      <rect x="${-pad}" y="${s.water}" width="${w + pad * 2}" height="${h - s.water}" fill="url(#${orca.id}-depth)"/>
    </g>`
    body += orcaTravel(orca, surfaceRipple(orca, sky))
  } else {
    body += `<g class="banner-orca">${spriteMarkup(s.orcaSprite, s.orcaX, s.orcaY, orcaPalette(sky))}</g>`
    body += `<g class="banner-wave-near">${near}</g>`
    body += `<g class="banner-splash">${spriteMarkup(SPLASH_SPRITE, s.orcaX + 2, Math.max(2, s.crestAtOrca - 3), { S: sky.foam })}</g>`
  }

  if (s.sparkles.length) {
    for (let g = 0; g < 2; g++) {
      const rects = s.sparkles
        .filter((sp) => sp.group === g)
        .map((sp) => `<rect x="${sp.x}" y="${sp.y}" width="1" height="1" fill="${sky.foam}"/>`)
        .join('')
      if (rects) body += `<g class="banner-sparkle banner-sparkle-${g}">${rects}</g>`
    }
  }

  return `<svg class="banner" viewBox="0 0 ${w} ${h}" preserveAspectRatio="${opts.layout === 'stats' ? 'none' : 'xMidYMid slice'}" shape-rendering="crispEdges" role="img" aria-label="${opts.layout === 'stats' ? 'Animated Orca surfacing and breathing in the ocean' : 'Animated pixel ocean with a leaping Orca drawn from your usage'}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`
}

// Compose a fresh scene at a consistent ~4 CSS-pixel art grid for each card.
// Its viewBox follows the measured card, so no slice/crop or oversized whale is needed.
export function pixelStatsBackground(report, { width = 360, height = 224, waterline, skyHour = new Date().getHours(), artId = 'orca' } = {}) {
  const h = Math.max(40, Math.round(height / 4))
  return pixelBanner(report, {
    layout: 'stats',
    skyHour,
    artId,
    w: Math.max(48, Math.round(width / 4)),
    h,
    waterline: waterline != null && height > 0 ? h * waterline / height : undefined,
  })
}
