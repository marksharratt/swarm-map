// Builds the map as one SVG string. Pure: everything comes in as arguments.
//
// Animation is SMIL. A redraw replaces the whole document, so every
// time-bound animation starts with a negative `begin` equal to its age and
// carries on from where the last frame left it.
import type { AgentNode, LogEvent, MapSession, StationId, Tally } from '../types'
import { STATIONS, modelShort } from './classify'
import { fmtTokens, fmtUsd, isLive, pct, secondsToFull } from './model'
import { c, fillTone, themeStyle } from './palette'

export const W = 520
/** Height of the map with no agents; each row of agents adds ROW_PITCH. */
const BASE_H = 452
const ROW_PITCH = 80
/** Agents per row in the band beneath the ring, and the most drawn. */
const PER_ROW = 6
const MAX_AGENTS = PER_ROW * 3
const CX = 260
const CY = 228
const CORE_R = 40
const RING = { rx: 168, ry: 150 }
const ST_R = 21
const SAT_R = 16
/** Horizontal room per agent in the band. */
const SAT_PITCH = 80
/** Stations sit clockwise from the top; Agents is placed at the bottom. */
const AGENTS_ANGLE = 90
/** How many recent events may draw a pulse at once. */
const MAX_PULSES = 24

export type MapInput = {
  now: number
  session: MapSession
  tally: Tally
  events: readonly LogEvent[]
  agents: readonly AgentNode[]
  isDetailed: boolean
  name?: string
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10
const sec = (ms: number) => `${r1(ms / 1000)}s`
const begin = (ageMs: number) => `${r1(-Math.max(0, ageMs) / 1000)}s`

type Pt = { x: number; y: number }

function onEllipse(deg: number, e: { rx: number; ry: number }): Pt {
  const a = (deg * Math.PI) / 180
  return { x: CX + e.rx * Math.cos(a), y: CY + e.ry * Math.sin(a) }
}

/** Station angles: Agents at the bottom, the rest spread evenly around it. */
export function stationAngles(): Record<StationId, number> {
  const out = {} as Record<StationId, number>
  const n = STATIONS.length
  const agentsIndex = STATIONS.findIndex(s => s.id === 'agents')
  STATIONS.forEach((s, i) => {
    out[s.id] = AGENTS_ANGLE + ((i - agentsIndex) * 360) / n
  })
  return out
}

const ANGLES = stationAngles()
export const stationPoint = (id: StationId): Pt => onEllipse(ANGLES[id], RING)

/** A point `d` along the line from a towards b. */
function toward(a: Pt, b: Pt, d: number): Pt {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return { x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len }
}

/** An arc from twelve o'clock, clockwise, covering `f` of the circle. */
function arc(cx: number, cy: number, r: number, f: number): string {
  const t = Math.max(0, Math.min(0.9999, f))
  if (t <= 0) return ''
  const a = t * 2 * Math.PI - Math.PI / 2
  const x = cx + r * Math.cos(a)
  const y = cy + r * Math.sin(a)
  return `M${r1(cx)},${r1(cy - r)} A${r},${r} 0 ${t > 0.5 ? 1 : 0} 1 ${r1(x)},${r1(y)}`
}

function label(x: number, y: number, text: string, size: number, tone: string, weight = 400): string {
  return (
    `<text x="${r1(x)}" y="${r1(y)}" text-anchor="middle" font-size="${size}" font-weight="${weight}" ` +
    `fill="${tone}" stroke="${c('ground')}" stroke-width="3.5" paint-order="stroke">${esc(text)}</text>`
  )
}

/** The drawing's height for this many agents. */
export function mapHeight(agentCount: number): number {
  const rows = Math.ceil(Math.min(agentCount, MAX_AGENTS) / PER_ROW)
  return BASE_H + rows * ROW_PITCH
}

function backdrop(h: number): string {
  const contours = [
    [66, 62],
    [104, 96],
    [140, 128],
  ]
    .map(
      ([rx, ry]) =>
        `<ellipse cx="${CX}" cy="${CY}" rx="${rx}" ry="${ry}" fill="none" stroke="${c('line')}" ` +
        `stroke-width="0.7" stroke-dasharray="2 5" opacity="0.45"/>`,
    )
    .join('')
  return `<rect width="${W}" height="${h}" rx="12" fill="${c('ground')}"/>${contours}`
}

function spokes(t: Tally): string {
  return STATIONS.map(s => {
    const p = stationPoint(s.id)
    const from = toward({ x: CX, y: CY }, p, CORE_R + 8)
    const to = toward(p, { x: CX, y: CY }, ST_R + 2)
    const use = Math.min(1, Math.log2(1 + (t[s.id]?.count ?? 0)) / 7)
    const base =
      `<line x1="${r1(from.x)}" y1="${r1(from.y)}" x2="${r1(to.x)}" y2="${r1(to.y)}" ` +
      `stroke="${c('spoke')}" stroke-width="${r1(1 + use * 2.6)}" stroke-linecap="round"/>`
    if (use <= 0) return base
    const tone = s.id === 'memory' ? c('teal') : c('accent')
    return (
      base +
      `<line x1="${r1(from.x)}" y1="${r1(from.y)}" x2="${r1(to.x)}" y2="${r1(to.y)}" ` +
      `stroke="${tone}" stroke-width="${r1(1 + use * 2.6)}" stroke-linecap="round" opacity="${r1(use * 0.55)}"/>`
    )
  }).join('')
}

function pulses(events: readonly LogEvent[], now: number): string {
  const out: string[] = []
  const lanes = new Map<string, number>()
  // Only the latest calls fly: a burst would otherwise swell the document.
  for (const e of events.slice(-MAX_PULSES)) {
    if (e.loop !== 'main' || e.kind !== 'tool' || !e.station) continue
    const p = stationPoint(e.station)
    const age = now - e.t
    const from = toward({ x: CX, y: CY }, p, CORE_R + 6)
    const to = toward(p, { x: CX, y: CY }, ST_R)
    if (age < 900) {
      const lane = lanes.get(e.station) ?? 0
      lanes.set(e.station, lane + 1)
      const off = (lane % 3) * 5 - 5
      const nx = -(to.y - from.y)
      const ny = to.x - from.x
      const nl = Math.hypot(nx, ny) || 1
      const dx = (nx / nl) * off
      const dy = (ny / nl) * off
      const path = `M${r1(from.x + dx)},${r1(from.y + dy)} L${r1(to.x + dx)},${r1(to.y + dy)}`
      for (const [i, scale] of [1, 0.73, 0.46].entries()) {
        out.push(
          `<circle r="${r1(3.8 * scale)}" fill="${c('hot')}" opacity="0">` +
            `<animateMotion path="${path}" dur="0.8s" begin="${begin(age - i * 45)}" fill="freeze"/>` +
            `<animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.7;0.82" dur="0.8s" ` +
            `begin="${begin(age - i * 45)}" fill="freeze"/></circle>`,
        )
      }
      out.push(
        `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${ST_R}" fill="none" stroke="${c('hot')}" opacity="0">` +
          `<animate attributeName="r" values="${ST_R};${ST_R + 11}" dur="0.45s" begin="${begin(age - 800)}" fill="freeze"/>` +
          `<animate attributeName="opacity" values="0.8;0" dur="0.45s" begin="${begin(age - 800)}" fill="freeze"/></circle>`,
      )
    }
    // The answer flying home: grey for success, red for an error.
    if (e.status !== 'running' && e.ms !== undefined) {
      const back = now - (e.t + e.ms)
      if (back >= 0 && back < 900) {
        const path = `M${r1(to.x)},${r1(to.y)} L${r1(from.x)},${r1(from.y)}`
        const tone = e.status === 'error' ? c('red') : c('ash')
        out.push(
          `<circle r="2.6" fill="${tone}" opacity="0">` +
            `<animateMotion path="${path}" dur="0.8s" begin="${begin(back)}" fill="freeze"/>` +
            `<animate attributeName="opacity" values="0;0.9;0.9;0" keyTimes="0;0.1;0.7;0.85" dur="0.8s" ` +
            `begin="${begin(back)}" fill="freeze"/></circle>`,
        )
      }
    }
  }
  return out.join('')
}

function route(events: readonly LogEvent[], now: number): string {
  const legs = events
    .filter(e => e.loop === 'main' && e.kind === 'tool' && e.station && now - e.t < 60_000)
    .map(e => ({ station: e.station!, t: e.t }))
  const stops: { station: StationId; t: number }[] = []
  for (const l of legs) if (stops[stops.length - 1]?.station !== l.station) stops.push(l)
  const tail = stops.slice(-8)
  const out: string[] = []
  for (let i = 1; i < tail.length; i++) {
    const a = stationPoint(tail[i - 1]!.station)
    const b = stationPoint(tail[i]!.station)
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const ctrl = toward(mid, { x: CX, y: CY }, Math.hypot(mid.x - CX, mid.y - CY) * 0.45)
    const recency = i / (tail.length - 1)
    const age = now - tail[i]!.t
    const fade = age > 40_000 ? Math.max(0, 1 - (age - 40_000) / 20_000) : 1
    out.push(
      `<path d="M${r1(a.x)},${r1(a.y)} Q${r1(ctrl.x)},${r1(ctrl.y)} ${r1(b.x)},${r1(b.y)}" fill="none" ` +
        `stroke="${c('trail')}" stroke-width="${i === tail.length - 1 ? 1.5 : 1.1}" ` +
        `opacity="${r1((0.12 + recency * 0.5) * fade)}"/>`,
    )
  }
  return out.join('')
}

const ICONS: Record<StationId, string> = {
  files: 'M-6,-8 h8 l4,4 v12 h-12 z M2,-8 v4 h4',
  search: 'M-2,-2 m-5,0 a5,5 0 1,0 10,0 a5,5 0 1,0 -10,0 M2,2 l5,5',
  shell: 'M-7,-5 l5,5 l-5,5 M1,6 h7',
  web: 'M-7,0 a7,7 0 1,0 14,0 a7,7 0 1,0 -14,0 M-7,0 h14 M0,-7 c-4,4 -4,10 0,14 M0,-7 c4,4 4,10 0,14',
  mcp: 'M-6,-6 h5 v5 h-5 z M1,1 h5 v5 h-5 z M-1,-3.5 h4.5 v4.5',
  agents: 'M-4,-3 a3,3 0 1,0 0.1,0 M4,-3 a3,3 0 1,0 0.1,0 M-9,7 c1,-5 9,-5 10,0 M-1,7 c1,-5 9,-5 10,0',
  skills: 'M0,-8 l2.4,5 5.6,0.8 -4,3.9 1,5.5 -5,-2.6 -5,2.6 1,-5.5 -4,-3.9 5.6,-0.8 z',
  memory: 'M-7,-6 h14 v12 h-14 z M-4,-6 v-2 M0,-6 v-2 M4,-6 v-2 M-4,6 v2 M0,6 v2 M4,6 v2',
  plan: 'M-6,-6 h2 M-1,-6 h7 M-6,0 h2 M-1,0 h7 M-6,6 h2 M-1,6 h7',
}

function stations(t: Tally, now: number): string {
  return STATIONS.map(s => {
    const p = stationPoint(s.id)
    const n = t[s.id]
    const running = (n?.running ?? 0) > 0
    const sinceUse = now - (n?.lastAt ?? 0)
    const hasError = n !== undefined && n.errorAt > 0 && now - n.errorAt < 6000
    const glyph = hasError
      ? c('red')
      : running || sinceUse < 3200
        ? c('hot')
        : s.id === 'memory' && (n?.count ?? 0) > 0
          ? c('teal')
          : c('ash')
    const parts: string[] = [`<g><title>${esc(`${s.label}: ${n?.count ?? 0} calls`)}</title>`]
    if (running) {
      parts.push(
        `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="32" fill="${c('accent')}" opacity="0.16"/>`,
        `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${ST_R}" fill="none" stroke="${c('accent')}" stroke-width="1">` +
          `<animate attributeName="r" values="${ST_R};${ST_R + 15}" dur="1.4s" repeatCount="indefinite"/>` +
          `<animate attributeName="opacity" values="0.9;0" dur="1.4s" repeatCount="indefinite"/></circle>`,
        `<path d="${arc(p.x, p.y, 26, 0.18)}" fill="none" stroke="${c('accent')}" stroke-width="2.2" stroke-linecap="round">` +
          `<animateTransform attributeName="transform" type="rotate" from="0 ${r1(p.x)} ${r1(p.y)}" ` +
          `to="360 ${r1(p.x)} ${r1(p.y)}" dur="6s" repeatCount="indefinite"/></path>`,
      )
    } else if (sinceUse < 3200) {
      parts.push(
        `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="32" fill="${c('accent')}" opacity="0">` +
          `<animate attributeName="opacity" values="0.3;0" dur="3.2s" begin="${begin(sinceUse)}" fill="freeze"/></circle>`,
      )
    }
    parts.push(
      `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${ST_R}" fill="${c('raised')}" ` +
        `stroke="${hasError ? c('red') : running ? c('accent') : c('line')}" stroke-width="1.2"/>`,
      `<path transform="translate(${r1(p.x)},${r1(p.y)})" d="${ICONS[s.id]}" fill="none" stroke="${glyph}" ` +
        `stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`,
      label(p.x, p.y + 36, s.label, 11.5, running || sinceUse < 3200 ? c('bone') : c('ash')),
      label(p.x, p.y + 48, String(n?.count ?? 0), 9.5, c('dim')),
    )
    if (n && n.errors > 0 && hasError) {
      parts.push(
        `<circle cx="${r1(p.x - 16)}" cy="${r1(p.y - 16)}" r="7.5" fill="${c('red')}"/>` +
          `<text x="${r1(p.x - 16)}" y="${r1(p.y - 13)}" text-anchor="middle" font-size="8" fill="#fff">` +
          `${n.errors > 99 ? '99+' : n.errors}</text>`,
      )
    }
    if ((n?.running ?? 0) > 1) {
      parts.push(
        `<rect x="${r1(p.x + 9)}" y="${r1(p.y - 24)}" width="18" height="12" rx="6" fill="${c('accent')}"/>` +
          `<text x="${r1(p.x + 18)}" y="${r1(p.y - 15)}" text-anchor="middle" font-size="8" fill="${c('ground')}">` +
          `×${n!.running}</text>`,
      )
    }
    parts.push('</g>')
    return parts.join('')
  }).join('')
}

function core(s: MapSession, now: number, name: string, isBusy: boolean): string {
  const tone = c(fillTone(s.contextPct))
  const breath = isBusy ? '1.6s' : '4.8s'
  const modelHot = s.prevModel !== undefined && now - s.modelChangedAt < 8000
  const parts = [
    `<g><title>${esc(
      `${modelShort(s.model) || 'model'}: context ${s.contextPct}% (${fmtTokens(s.contextTokens)} of ` +
        `${fmtTokens(s.window)}), session ${fmtUsd(s.usd)} estimated`,
    )}</title>`,
    `<circle cx="${CX}" cy="${CY}" r="43" fill="${c('accent')}" opacity="0.05">` +
      `<animate attributeName="r" values="43;53;43" dur="${breath}" repeatCount="indefinite"/>` +
      `<animate attributeName="opacity" values="0.05;0.12;0.05" dur="${breath}" repeatCount="indefinite"/></circle>`,
    `<circle cx="${CX}" cy="${CY}" r="${CORE_R}" fill="${c('raised')}" stroke="${isBusy ? c('accent') : c('line')}" stroke-width="1.3"/>`,
    `<circle cx="${CX}" cy="${CY}" r="46" fill="none" stroke="${c('spoke')}" stroke-width="2.2"/>`,
    `<path d="${arc(CX, CY, 46, s.contextPct / 100)}" fill="none" stroke="${tone}" stroke-width="2.2" stroke-linecap="round"/>`,
    label(CX, CY - 17, `${s.contextPct}%`, 8, c('dim')),
    label(CX, CY + 4, name, name.length > 7 ? 11 : 13, c('bone'), 600),
    label(CX, CY + 17, modelShort(s.model), 9, modelHot ? c('hot') : c('ash')),
    '</g>',
  ]
  const ring = (age: number, tone: string, to: number, dur: number) =>
    age >= 0 && age < dur
      ? `<circle cx="${CX}" cy="${CY}" r="${CORE_R}" fill="none" stroke="${tone}" stroke-width="1.2" opacity="0">` +
        `<animate attributeName="r" values="${CORE_R};${to}" dur="${sec(dur)}" begin="${begin(age)}" fill="freeze"/>` +
        `<animate attributeName="opacity" values="0.9;0" dur="${sec(dur)}" begin="${begin(age)}" fill="freeze"/></circle>`
      : ''
  parts.push(ring(now - s.answeredAt, c('bone'), 78, 1100))
  parts.push(ring(now - s.compactedAt, c('teal'), 90, 1800))
  if (modelHot) parts.push(ring(now - s.modelChangedAt, c('hot'), 70, 1200))
  return parts.join('')
}

/** Agents in tree order, so a child sits beside its parent on the arc. */
export function orderAgents(list: readonly AgentNode[]): { node: AgentNode; depth: number }[] {
  const ids = new Set(list.map(a => a.id))
  const kids = new Map<string, AgentNode[]>()
  const roots: AgentNode[] = []
  for (const a of [...list].sort((x, y) => x.startTime - y.startTime)) {
    if (a.parentId && ids.has(a.parentId)) kids.set(a.parentId, [...(kids.get(a.parentId) ?? []), a])
    else roots.push(a)
  }
  const out: { node: AgentNode; depth: number }[] = []
  const walk = (a: AgentNode, depth: number) => {
    out.push({ node: a, depth })
    for (const k of kids.get(a.id) ?? []) walk(k, depth + 1)
  }
  roots.forEach(r => walk(r, 0))
  return out
}

const GLYPH: Record<string, string> = {
  explore: 'E',
  plan: 'P',
  'general-purpose': 'G',
  fork: 'F',
  implementer: 'I',
  checker: 'C',
  scout: 'S',
  teammate: 'T',
}

function satellites(input: MapInput): string {
  const { agents, events, now, isDetailed } = input
  const all = orderAgents(agents)
  if (all.length === 0) return ''
  const ordered = all.slice(0, MAX_AGENTS)
  // A band of rows beneath the Agents station, each row centred.
  const hub = stationPoint('agents')
  const top = hub.y + 104
  const at = new Map<string, Pt>()
  ordered.forEach(({ node }, i) => {
    const row = Math.floor(i / PER_ROW)
    const inRow = Math.min(PER_ROW, ordered.length - row * PER_ROW)
    const col = i % PER_ROW
    at.set(node.id, { x: CX + (col - (inRow - 1) / 2) * SAT_PITCH, y: top + row * ROW_PITCH })
  })
  const recent = new Map<string, LogEvent>()
  for (const e of events) if (e.loop !== 'main' && e.kind === 'tool' && now - e.t < 1200) recent.set(e.loop, e)

  const out: string[] = []
  for (const { node: a, depth } of ordered) {
    const p = at.get(a.id)!
    const from = (a.parentId && at.get(a.parentId)) || hub
    const live = isLive(a)
    const age = a.endTime ? now - a.endTime : 0
    const fade = live ? 1 : Math.max(0.25, 1 - age / 60_000)
    const r = Math.max(11, SAT_R - depth * 2)
    const fill = pct(a.tokenCount, a.window)
    const toFull = live ? secondsToFull(a.samples, a.window) : undefined
    const isBurning = toFull !== undefined && toFull < 120
    const edge =
      a.status === 'failed' || a.status === 'stopped'
        ? c('red')
        : a.status === 'completed'
          ? c('teal')
          : live
            ? c('accent')
            : c('line')
    let tether: string
    if (from !== hub && Math.abs(from.y - p.y) < 1) {
      // A child beside its parent in the same row: a short arch over the gap.
      const side = p.x > from.x ? 1 : -1
      const sx = from.x + side * (r + 6)
      const ex = p.x - side * (r + 6)
      tether = `M${r1(sx)},${r1(p.y - 6)} Q${r1((sx + ex) / 2)},${r1(p.y - 22)} ${r1(ex)},${r1(p.y - 6)}`
    } else {
      const start = from === hub ? { x: hub.x, y: hub.y + ST_R } : { x: from.x, y: from.y + r + 4 }
      const end = { x: p.x, y: p.y - r - 4 }
      const midY = (start.y + end.y) / 2
      tether =
        `M${r1(start.x)},${r1(start.y)} C${r1(start.x)},${r1(midY)} ${r1(end.x)},${r1(midY)} ${r1(end.x)},${r1(end.y)}`
    }
    const tip = [
      a.description,
      `${a.type}${a.model ? ` on ${modelShort(a.model)}` : ''}${a.effort ? `, ${a.effort} effort` : ''}`,
      `${a.status}, ${fmtTokens(a.tokenCount)} of ${fmtTokens(a.window)} tokens (${fill}%), ${fmtUsd(a.usd)} est.`,
      a.label ? `now: ${a.label}` : '',
      isBurning ? `fills its window in about ${Math.round(toFull!)} s at this rate` : '',
    ]
      .filter(Boolean)
      .join('\n')
    out.push(`<g opacity="${r1(fade)}"><title>${esc(tip)}</title>`)
    out.push(
      `<path d="${tether}" fill="none" stroke="${live ? c('accent') : c('line')}" stroke-width="1" ` +
        `stroke-dasharray="${live ? '3 3' : '1 4'}" opacity="0.7">` +
        (live ? `<animate attributeName="stroke-dashoffset" values="12;0" dur="0.9s" repeatCount="indefinite"/>` : '') +
        `</path>`,
    )
    const ev = recent.get(a.id)
    if (ev) {
      const evAge = now - ev.t
      out.push(
        `<circle r="2.6" fill="${c('hot')}" opacity="0"><animateMotion path="${tether}" dur="0.7s" ` +
          `begin="${begin(evAge)}" fill="freeze"/><animate attributeName="opacity" values="0;1;0" dur="0.7s" ` +
          `begin="${begin(evAge)}" fill="freeze"/></circle>`,
      )
    }
    if (isBurning) {
      out.push(
        `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${r + 9}" fill="${c('red')}" opacity="0.15">` +
          `<animate attributeName="opacity" values="0.05;0.3;0.05" dur="1s" repeatCount="indefinite"/></circle>`,
      )
    }
    out.push(
      `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${r}" fill="${c('raised')}" stroke="${edge}" stroke-width="1.2"/>`,
      `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${r + 4}" fill="none" stroke="${c('spoke')}" stroke-width="2"/>`,
      `<path d="${arc(p.x, p.y, r + 4, fill / 100)}" fill="none" stroke="${c(fillTone(fill))}" stroke-width="2" stroke-linecap="round"/>`,
      `<text x="${r1(p.x)}" y="${r1(p.y + 4)}" text-anchor="middle" font-size="${depth ? 9 : 11}" font-weight="600" ` +
        `fill="${live ? c('hot') : c('ash')}">${esc(GLYPH[a.type.toLowerCase()] ?? a.type.charAt(0).toUpperCase())}</text>`,
    )
    if (live && a.status === 'running') {
      out.push(
        `<path d="${arc(p.x, p.y, r + 8, 0.2)}" fill="none" stroke="${c('accent')}" stroke-width="1.4" stroke-linecap="round">` +
          `<animateTransform attributeName="transform" type="rotate" from="0 ${r1(p.x)} ${r1(p.y)}" ` +
          `to="360 ${r1(p.x)} ${r1(p.y)}" dur="2.4s" repeatCount="indefinite"/></path>`,
      )
    }
    if (isDetailed) {
      // A tick per station around the node, lit by how much the agent used it.
      STATIONS.forEach(s => {
        const count = a.tally[s.id]?.count ?? 0
        if (count === 0) return
        const ang = (ANGLES[s.id] * Math.PI) / 180
        const tx = p.x + (r + 11) * Math.cos(ang)
        const ty = p.y + (r + 11) * Math.sin(ang)
        const lit = ev?.station === s.id
        out.push(
          `<circle cx="${r1(tx)}" cy="${r1(ty)}" r="${r1(1.2 + Math.min(2, Math.log2(1 + count) / 2))}" ` +
            `fill="${lit ? c('hot') : c('ash')}" opacity="${lit ? 1 : 0.7}"/>`,
        )
      })
    }
    if (!live) {
      const mark = a.status === 'completed' ? '✓' : '×'
      out.push(
        `<text x="${r1(p.x + r - 1)}" y="${r1(p.y - r + 5)}" font-size="9" fill="${edge}" text-anchor="middle">${mark}</text>`,
      )
    }
    const ly = p.y + r + 16
    out.push(
      label(p.x, ly, shortLabel(a.description || a.type), 9.5, live ? c('bone') : c('ash')),
      label(p.x, ly + 11, `${fmtTokens(a.tokenCount)} · ${fmtUsd(a.usd)}`, 8.5, c('dim')),
      '</g>',
    )
  }
  if (all.length > ordered.length) {
    out.push(label(W - 40, mapHeight(all.length) - 14, `+${all.length - ordered.length} more`, 9, c('dim')))
  }
  return out.join('')
}

function shortLabel(s: string): string {
  // About 13 characters fit the 80 px each agent has at 9.5 px.
  const words = s.trim().split(/\s+/).slice(0, 2).join(' ')
  return words.length > 13 ? `${words.slice(0, 12)}…` : words
}

/** The whole map. */
export function drawMap(input: MapInput): string {
  const isBusy = input.events.some(e => e.status === 'running') || input.agents.some(a => a.status === 'running')
  const h = mapHeight(input.agents.length)
  const body = [
    backdrop(h),
    input.isDetailed ? route(input.events, input.now) : '',
    spokes(input.tally),
    pulses(input.events, input.now),
    stations(input.tally, input.now),
    satellites(input),
    core(input.session, input.now, input.name ?? 'CLAUDE', isBusy),
  ].join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" width="${W}" height="${h}">` +
    `<style>${themeStyle()}</style>${body}</svg>`
  )
}
