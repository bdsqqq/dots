/**
 * Front view of a DJI Mic 2–style transmitter: clear shell over a PCB, grille on top,
 * side buttons, 3.5 mm input jack. One generator feeds the .icns and Dock frames.
 */
export type IconState = 'idle' | 'working' | 'done' | 'failed'

const W = 1024
// Device body, roughly the transmitter's 1 : 1.55 proportions, centred on Apple's icon grid.
const B = { x: 262, y: 112, w: 500, h: 800, r: 118 }
const win = { x: 312, y: 372, w: 400, h: 412, r: 54 }

const led: Record<IconState, string> = { idle: '#6fd3ff', working: '#ff4b3e', done: '#5be38a', failed: '#ffb23e' }

/** Copper traces from the capsule (under the grille) down through the PCB to the jack. */
const traces = [
  'M512 392 V470 H430 V560 H380 V700',
  'M512 392 V470 H594 V545 H646 V700',
  'M470 392 V430 H350 V520',
  'M554 392 V430 H674 V610',
  'M512 600 V742',
  'M430 600 H462 V690 H560 V742',
]

function grille() {
  const holes: string[] = []
  // Perforated pill, as on the transmitter's top face.
  for (let row = 0; row < 5; row++) {
    const y = 176 + row * 30, offset = row % 2 ? 15 : 0
    for (let x = 352 + offset; x <= 672; x += 30) {
      const dx = (x - 512) / 168, dy = (y - 236) / 82
      if (dx * dx + dy * dy <= 1) holes.push(`<circle cx="${x}" cy="${y}" r="8.5" fill="#05070a"/><circle cx="${x}" cy="${y - 2}" r="7" fill="#0c1016"/>`)
    }
  }
  return `<rect x="318" y="148" width="388" height="176" rx="88" fill="#171b22"/>
  <rect x="318" y="148" width="388" height="176" rx="88" fill="none" stroke="#2c323c" stroke-width="4"/>
  ${holes.join('')}`
}

function chip(x: number, y: number, w: number, h: number, pins = 4) {
  const legs: string[] = []
  for (let i = 0; i < pins; i++) {
    const px = x + ((i + 0.5) * w) / pins
    legs.push(`<rect x="${px - 4}" y="${y - 10}" width="8" height="10" fill="#b98a4a"/><rect x="${px - 4}" y="${y + h}" width="8" height="10" fill="#b98a4a"/>`)
  }
  return `${legs.join('')}<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="#141619"/><rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h * 0.3}" rx="3" fill="#24272c"/>`
}

/** A point along a trace polyline at fraction t (0..1). */
function along(path: string, t: number) {
  const points: [number, number][] = []
  let cx = 0, cy = 0
  for (const [, cmd, value] of path.matchAll(/([MVH])\s*([\d.]+(?:\s+[\d.]+)?)/g)) {
    const n = value!.split(/\s+/).map(Number)
    if (cmd === 'M') { cx = n[0]!; cy = n[1]! } else if (cmd === 'V') { cy = n[0]! } else { cx = n[0]! }
    points.push([cx, cy])
  }
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i]![0], p[1] - points[i]![1]))
  let remaining = t * lengths.reduce((a, b) => a + b, 0)
  for (const [i, length] of lengths.entries()) {
    if (remaining <= length) {
      const a = points[i]!, b = points[i + 1]!, f = length ? remaining / length : 0
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f] as const
    }
    remaining -= length
  }
  return points.at(-1)!
}

/** Level meter bars: a smooth, deterministic "voice" rather than random noise. */
function meter(phase: number, active: boolean) {
  const bars: string[] = []
  for (let i = 0; i < 7; i++) {
    const level = active ? 0.25 + 0.75 * Math.abs(Math.sin(phase * Math.PI * 2 * (1 + i * 0.13) + i * 0.9)) * (0.55 + 0.45 * Math.sin(phase * Math.PI * 2 + i)) : 0.18
    const h = Math.max(6, level * 54)
    bars.push(`<rect x="${457 + i * 16}" y="${663 - h}" width="10" height="${h}" rx="3" fill="${active ? (level > 0.8 ? '#ffb23e' : '#5be38a') : '#2a3a33'}"/>`)
  }
  return `<rect x="446" y="598" width="132" height="76" rx="10" fill="#07090b" stroke="#2a2f36" stroke-width="3"/>${bars.join('')}`
}

export function renderIcon(state: IconState, phase = 0): string {
  const working = state === 'working'
  const lit = state === 'done' || working
  const pulses = working
    ? traces.map((path, i) => {
      const [x, y] = along(path, (phase + i * 0.17) % 1)
      return `<circle cx="${x}" cy="${y}" r="22" fill="#ffcf7a" opacity=".18"/><circle cx="${x}" cy="${y}" r="11" fill="#ffe2a8" opacity=".9"/>`
    }).join('')
    : ''
  const ledGlow = working ? 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(phase * Math.PI * 2)) : 1
  const color = led[state]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${W}" viewBox="0 0 ${W} ${W}">
<defs>
  <linearGradient id="body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a3f47"/><stop offset=".45" stop-color="#1d2026"/><stop offset="1" stop-color="#0f1114"/></linearGradient>
  <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6b727d"/><stop offset=".5" stop-color="#2a2e35"/><stop offset="1" stop-color="#14161a"/></linearGradient>
  <linearGradient id="pcb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10261f"/><stop offset="1" stop-color="#0a1713"/></linearGradient>
  <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".28"/><stop offset=".35" stop-color="#ffffff" stop-opacity=".05"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
  <linearGradient id="button" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4a5059"/><stop offset="1" stop-color="#1b1e23"/></linearGradient>
  <radialGradient id="shadow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
  <clipPath id="window"><rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" rx="${win.r}"/></clipPath>
</defs>
<ellipse cx="512" cy="930" rx="300" ry="46" fill="url(#shadow)"/>
<!-- side buttons: power (left), record (right) -->
<rect x="236" y="402" width="40" height="120" rx="16" fill="url(#button)"/>
<rect x="748" y="402" width="40" height="120" rx="16" fill="url(#button)"/>
<rect x="748" y="548" width="40" height="64" rx="16" fill="url(#button)"/>
<rect x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}" rx="${B.r}" fill="url(#rim)"/>
<rect x="${B.x + 8}" y="${B.y + 8}" width="${B.w - 16}" height="${B.h - 16}" rx="${B.r - 8}" fill="url(#body)"/>
${grille()}
<!-- clear window over the circuitry -->
<rect x="${win.x - 6}" y="${win.y - 6}" width="${win.w + 12}" height="${win.h + 12}" rx="${win.r + 6}" fill="#0b0d10"/>
<g clip-path="url(#window)">
  <rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" fill="url(#pcb)"/>
  ${traces.map(p => `<path d="${p}" fill="none" stroke="${lit ? '#c8924a' : '#6b5232'}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`).join('')}
  ${traces.map(p => { const [x, y] = along(p, 1); return `<circle cx="${x}" cy="${y}" r="13" fill="#b98a4a"/><circle cx="${x}" cy="${y}" r="5" fill="#0a1713"/>` }).join('')}
  <circle cx="512" cy="392" r="30" fill="#1c1f24" stroke="#c8924a" stroke-width="6"/><circle cx="512" cy="392" r="13" fill="#0a0c0f"/>
  ${chip(352, 584, 64, 52)}${chip(608, 640, 72, 46, 5)}${chip(376, 712, 52, 36, 3)}
  ${meter(phase, working)}
  ${pulses}
  <rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" fill="url(#glass)"/>
</g>
<rect x="${win.x}" y="${win.y}" width="${win.w}" height="${win.h}" rx="${win.r}" fill="none" stroke="#ffffff" stroke-opacity=".14" stroke-width="4"/>
<!-- status LED -->
<circle cx="640" cy="418" r="34" fill="${color}" opacity="${(0.22 * ledGlow).toFixed(3)}"/>
<circle cx="640" cy="418" r="14" fill="${color}" opacity="${(0.4 + 0.6 * ledGlow).toFixed(3)}"/>
<circle cx="636" cy="413" r="5" fill="#ffffff" opacity=".7"/>
<!-- 3.5 mm input jack -->
<circle cx="512" cy="846" r="34" fill="#0b0d10" stroke="#5b616b" stroke-width="7"/>
<circle cx="512" cy="846" r="15" fill="#000"/>
<circle cx="505" cy="839" r="4" fill="#ffffff" opacity=".35"/>
<!-- top-edge highlight -->
<path d="M${B.x + 60} ${B.y + 22} H${B.x + B.w - 60}" stroke="#ffffff" stroke-opacity=".25" stroke-width="6" stroke-linecap="round"/>
</svg>`
}

/** 16–32 px: same silhouette (grille, window, LED, jack) without detail that turns to mush. */
export function renderSmallIcon(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
<rect x="13" y="21" width="4" height="10" rx="1.5" fill="#3c424b"/><rect x="47" y="21" width="4" height="10" rx="1.5" fill="#3c424b"/>
<rect x="15" y="5" width="34" height="54" rx="9" fill="#24282e" stroke="#5a616b" stroke-width="1.5"/>
<rect x="20" y="9" width="24" height="11" rx="5.5" fill="#0a0c0f"/>
<g fill="#2b3038">${[23,27,31,35,39,41].slice(0,5).map(x=>`<circle cx="${x+2}" cy="14.5" r="1.3"/>`).join('')}</g>
<rect x="19" y="24" width="26" height="25" rx="4" fill="#12291f"/>
<path d="M32 27 V33 H25 V41 M32 33 H39 V41" fill="none" stroke="#c8924a" stroke-width="2" stroke-linecap="round"/>
<circle cx="40" cy="27.5" r="2" fill="#6fd3ff"/>
<circle cx="32" cy="54" r="2.6" fill="#000" stroke="#6a717b" stroke-width="1"/>
</svg>`
}

export const FRAME_COUNT = 24
