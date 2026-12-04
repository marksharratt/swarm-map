// Builds the map as one SVG string. Pure: everything comes in as arguments.
//
// The layout is worked out for the size it is given: the ring of stations
// takes what is left after a band for the agents, below the ring in a tall
// pane and beside it in a wide one.
//
// Animation is SMIL. A redraw replaces the whole document, so every
// time-bound animation starts with a negative `begin` equal to its age and
// carries on from where the last frame left it.
//
// In the Details view, pop-ups are plain SVG groups shown by CSS while their
// node is hovered (`:has(#n-x:hover) #p-x`). The frame runs no script, so they
// cannot be clicked open. The Map view draws none: it rings the selected node,
// and the pane shows that node's details below the map with the same lines.
import type { AgentNode, FileTouch, LogEvent, MapSession, StationId, Tally } from '../types'
import { STATIONS, clip, modelShort } from './classify'
import { burnRisk, fmtMs, fmtTokens, fmtUsd, isLive, pct, pruneAgents } from './model'
import { c, fillTone, themeStyle } from './palette'
import type { Token } from './palette'

const CORE_R = 40
const ST_R = 21
const SAT_R = 16
/** Room each agent takes in its band. */
const SAT_PITCH_X = 82
const SAT_PITCH_Y = 78
/** The smallest drawing laid out; a smaller pane scales it down. */
export const MIN_W = 340
export const MIN_H = 340
/** The least room the ring needs, across or down, beside an agents band. */
const RING_ROOM = 330
/** How many recent events may draw a pulse at once. */
const MAX_PULSES = 24
const POP_FONT = 10
const POP_CHAR = 6.1
const POP_LINE = 14
const POP_MAX_CHARS = 52

export type MapInput = {
  now: number
  /** Width and height of the drawing in its own units (CSS pixels at zoom 1). */
  width: number
  height: number
  session: MapSession
  tally: Tally
  events: readonly LogEvent[]
  agents: readonly AgentNode[]
  files: readonly FileTouch[]
  isDetailed: boolean
  /** A minimised widget: the core alone, no stations or agents. */
  isGlance?: boolean
  /** The node whose details the Map view shows: 'core', 's-<station>' or 'a-<agent>'. */
  selected?: string
  name?: string
}

type Pt = { x: number; y: number }

type Side = 'bottom' | 'right' | 'none'

export type Layout = {
  w: number
  h: number
  cx: number
  cy: number
  rx: number
  ry: number
  side: Side
  angles: Record<StationId, number>
  /** Agent slots in drawing order. */
  slots: Pt[]
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r1 = (n: number) => Math.round(n * 10) / 10
const sec = (ms: number) => `${r1(ms / 1000)}s`
const begin = (ageMs: number) => `${r1(-Math.max(0, ageMs) / 1000)}s`
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/**
 * Lay the map out for a drawing of `w` by `h` holding `agentCount` agents.
 * The agents' band goes on the long side; the ring fills the rest.
 */
export function layout(w: number, h: number, agentCount: number): Layout {
  let W = Math.max(MIN_W, w)
  let H = Math.max(MIN_H, h)
  let side: Side = agentCount === 0 ? 'none' : W > H * 1.25 ? 'right' : 'bottom'
  const slots: Pt[] = []
  let area = { x0: 0, y0: 0, x1: W, y1: H }

  if (side === 'bottom') {
    const cols = Math.max(1, Math.floor((W - 16) / SAT_PITCH_X))
    const maxRows = Math.max(1, Math.floor((H * 0.4) / SAT_PITCH_Y))
    const rows = Math.min(maxRows, Math.ceil(agentCount / cols))
    const shown = Math.min(agentCount, rows * cols)
    const bandH = rows * SAT_PITCH_Y + 22
    // A small pane gets a taller canvas, drawn smaller, rather than a crushed ring.
    H = Math.max(H, RING_ROOM + bandH)
    area = { x0: 0, y0: 0, x1: W, y1: H - bandH }
    for (let i = 0; i < shown; i++) {
      const row = Math.floor(i / cols)
      const inRow = Math.min(cols, shown - row * cols)
      const col = i % cols
      slots.push({ x: W / 2 + (col - (inRow - 1) / 2) * SAT_PITCH_X, y: H - bandH + 40 + row * SAT_PITCH_Y })
    }
  } else if (side === 'right') {
    const rows = Math.max(1, Math.floor((H - 16) / SAT_PITCH_Y))
    const maxCols = Math.max(1, Math.floor((W * 0.4) / SAT_PITCH_X))
    const cols = Math.min(maxCols, Math.ceil(agentCount / rows))
    const shown = Math.min(agentCount, rows * cols)
    const bandW = cols * SAT_PITCH_X + 16
    W = Math.max(W, RING_ROOM + bandW)
    area = { x0: 0, y0: 0, x1: W - bandW, y1: H }
    for (let i = 0; i < shown; i++) {
      const col = Math.floor(i / rows)
      const inCol = Math.min(rows, shown - col * rows)
      const row = i % rows
      slots.push({
        x: W - bandW + SAT_PITCH_X / 2 + col * SAT_PITCH_X,
        y: H / 2 + (row - (inCol - 1) / 2) * SAT_PITCH_Y - 10,
      })
    }
  }

  // Room for a station's circle and the two lines of words under it.
  const cx = (area.x0 + area.x1) / 2
  const cy = (area.y0 + area.y1) / 2 - 8
  let rx = Math.max(110, (area.x1 - area.x0) / 2 - 48)
  let ry = Math.max(100, (area.y1 - area.y0) / 2 - 56)
  // Keep the ring from going too flat or too tall to read as a ring.
  rx = Math.min(rx, ry * 1.7)
  ry = Math.min(ry, rx * 1.35)

  const agentsAngle = side === 'right' ? 0 : 90
  const angles = {} as Record<StationId, number>
  const agentsIndex = STATIONS.findIndex(s => s.id === 'agents')
  STATIONS.forEach((s, i) => {
    angles[s.id] = agentsAngle + ((i - agentsIndex) * 360) / STATIONS.length
  })
  if (side === 'none') side = 'bottom'
  return { w: W, h: H, cx, cy, rx, ry, side, angles, slots }
}

const onRing = (g: Layout, deg: number, grow = 1): Pt => {
  const a = (deg * Math.PI) / 180
  return { x: g.cx + g.rx * grow * Math.cos(a), y: g.cy + g.ry * grow * Math.sin(a) }
}
const stationAt = (g: Layout, id: StationId): Pt => onRing(g, g.angles[id])
const coreOf = (g: Layout): Pt => ({ x: g.cx, y: g.cy })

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

/** A transparent disc that catches the pointer for a node's pop-up. */
const hit = (p: Pt, r: number) =>
  `<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="${r1(r)}" fill="transparent" class="hit"/>`

// ---------------------------------------------------------------- pop-ups

type Pop = { key: string; at: Pt; r: number; lines: PopLine[] }
/** One line of a node's details, shared by the pop-ups and the Map view's details box. */
export type PopLine = { text: string; tone?: Token; bold?: boolean }

/** What a node's details are built from. */
export type DetailInput = Pick<MapInput, 'now' | 'session' | 'tally' | 'events' | 'agents' | 'files'>

const line = (text: string, tone?: Token, bold?: boolean): PopLine => ({ text: clip(text, POP_MAX_CHARS), tone, bold })

/** The pop-up key for an agent: its id with anything outside [A-Za-z0-9_-] dropped. */
export const agentKey = (id: string) => `a-${id.replace(/[^A-Za-z0-9_-]/g, '')}`

function popups(g: Layout, pops: readonly Pop[]): { svg: string; css: string } {
  const svg: string[] = []
  const css: string[] = []
  for (const p of pops) {
    if (p.lines.length === 0) continue
    const width = Math.min(g.w - 12, Math.max(...p.lines.map(l => l.text.length)) * POP_CHAR + 20)
    const height = p.lines.length * POP_LINE + 12
    // An agent in the band below the ring opens upwards, into the ring's open
    // lower area, so it never covers its neighbours. Anything else opens beside
    // its node, on whichever side has room. All are kept inside the drawing.
    const isInLowerBand = p.key.startsWith('a-') && g.side === 'bottom' && p.at.y > g.cy + g.ry
    const right = p.at.x + p.r + 10 + width <= g.w - 6
    const x = isInLowerBand
      ? clamp(p.at.x - width / 2, 6, g.w - width - 6)
      : clamp(right ? p.at.x + p.r + 10 : p.at.x - p.r - 10 - width, 6, g.w - width - 6)
    const y = isInLowerBand
      ? clamp(p.at.y - p.r - 10 - height, 6, g.h - height - 6)
      : clamp(p.at.y - height / 2, 6, g.h - height - 6)
    const rows = p.lines
      .map(
        (l, i) =>
          `<text x="${r1(x + 10)}" y="${r1(y + 18 + i * POP_LINE)}" font-size="${POP_FONT}" ` +
          `${l.bold ? 'font-weight="600" ' : ''}fill="${c(l.tone ?? 'ash')}">${esc(l.text)}</text>`,
      )
      .join('')
    svg.push(
      `<g id="p-${p.key}" class="pop">` +
        `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(width)}" height="${r1(height)}" ` +
        `rx="7" fill="${c('raised')}" stroke="${c('line')}" stroke-width="1" opacity="0.97"/>${rows}</g>`,
    )
    css.push(`svg:has(#n-${p.key}:hover) #p-${p.key}{display:inline}`)
  }
  return { svg: svg.join(''), css: `.pop{display:none;pointer-events:none}.hit{cursor:default}${css.join('')}` }
}

/** A dashed amber ring round the node the Map view's details box shows. */
function selectionRing(p: Pop): string {
  return (
    `<circle id="sel-${p.key}" cx="${r1(p.at.x)}" cy="${r1(p.at.y)}" r="${r1(p.r + 6)}" fill="none" ` +
    `stroke="${c('accent')}" stroke-width="1.4" stroke-dasharray="3 3" pointer-events="none"/>`
  )
}

function eventLine(e: LogEvent, agents: readonly AgentNode[], showLoop: boolean): PopLine {
  const mark = e.status === 'running' ? '●' : e.status === 'error' ? '✕' : '·'
  const tag = showLoop && e.loop !== 'main' ? `[${agents.find(a => a.id === e.loop)?.tag ?? 'agent'}] ` : ''
  const time = e.status === 'running' ? 'running' : fmtMs(e.ms)
  const tone: Token | undefined = e.status === 'error' ? 'red' : e.status === 'running' ? 'accent' : undefined
  return line(`${mark} ${tag}${clip(e.label, 34)}  ${time}`, tone)
}

function stationPop(g: Layout, id: StationId, input: DetailInput): Pop {
  return { key: `s-${id}`, at: stationAt(g, id), r: ST_R, lines: stationLines(id, input) }
}

function stationLines(id: StationId, input: DetailInput): PopLine[] {
  const st = STATIONS.find(s => s.id === id)!
  const n = input.tally[id]
  const lines: PopLine[] = [
    line(`${st.label}: ${n?.count ?? 0} call${n?.count === 1 ? '' : 's'}${n?.errors ? `, ${n.errors} failed` : ''}`, 'bone', true),
  ]
  if (id === 'files' && input.files.length > 0) {
    for (const f of input.files.slice(0, 8)) {
      lines.push(line(`${clip(f.label, 30)}  ${f.reads}r${f.edits ? ` ${f.edits}e` : ''}`))
    }
    lines.push(line('Recent', 'dim'))
  }
  if (id === 'agents') {
    for (const a of [...input.agents].sort((x, y) => y.startTime - x.startTime).slice(0, 8)) {
      lines.push(
        line(
          `${isLive(a) ? '●' : a.status === 'completed' ? '✓' : '✕'} ${a.tag}  ${clip(a.description, 22)}  ${fmtTokens(a.tokenCount)}`,
          isLive(a) ? 'accent' : undefined,
        ),
      )
    }
    return lines
  }
  const recent = input.events.filter(e => e.kind === 'tool' && e.station === id).slice(-8).reverse()
  if (recent.length === 0) lines.push(line('Nothing yet', 'dim'))
  for (const e of recent) lines.push(eventLine(e, input.agents, true))
  return lines
}

function agentPop(a: AgentNode, at: Pt, r: number, input: DetailInput): Pop {
  return { key: agentKey(a.id), at, r, lines: agentLines(a, input) }
}

function agentLines(a: AgentNode, input: DetailInput): PopLine[] {
  const live = isLive(a)
  const fill = pct(a.tokenCount, a.window)
  const left = burnRisk(a)
  const used = STATIONS.filter(s => (a.tally[s.id]?.count ?? 0) > 0)
    .map(s => `${s.label} ${a.tally[s.id]!.count}`)
    .join(' · ')
  const lines: PopLine[] = [
    line(a.description || a.type, 'bone', true),
    line(`${a.tag} · ${a.type}${a.model ? ` · ${modelShort(a.model)}` : ''}${a.effort ? ` · ${a.effort}` : ''}`),
    line(
      `${a.status} · ${fmtMs((a.endTime ?? input.now) - a.startTime)}`,
      live ? 'accent' : a.status === 'completed' ? 'teal' : 'red',
    ),
    line(`${fmtTokens(a.tokenCount)} of ${fmtTokens(a.window)} tokens (${fill}%) · ${fmtUsd(a.usd)} est.`),
  ]
  if (a.input + a.output + a.cacheRead + a.cacheWrite > 0) {
    lines.push(
      line(`in ${fmtTokens(a.input)} · out ${fmtTokens(a.output)} · cache ${fmtTokens(a.cacheRead)}/${fmtTokens(a.cacheWrite)}`, 'dim'),
    )
  }
  if (a.label) lines.push(line(`Now: ${a.label}`, 'hot'))
  if (left !== undefined) lines.push(line(`May fill its window in about ${Math.round(left)} s`, 'red'))
  if (used) lines.push(line(used, 'dim'))
  const recent = input.events.filter(e => e.loop === a.id && e.kind === 'tool').slice(-5).reverse()
  for (const e of recent) lines.push(eventLine(e, input.agents, false))
  return lines
}

function corePop(g: Layout, s: MapSession): Pop {
  return { key: 'core', at: coreOf(g), r: CORE_R, lines: coreLines(s) }
}

function coreLines(s: MapSession): PopLine[] {
  const lines: PopLine[] = [
    line(`${modelShort(s.model) || 'model'} · context ${s.contextPct}%`, 'bone', true),
    line(`${fmtTokens(s.contextTokens)} of ${fmtTokens(s.window)} tokens`),
    line(`Session ${fmtUsd(s.usd)} estimated${s.hasUnknownPrice ? ' (a price unknown)' : ''}`),
  ]
  const max = s.breakdownMax || s.window
  for (const b of [...s.breakdown].sort((x, y) => y.tokens - x.tokens).slice(0, 6)) {
    lines.push(line(`${clip(b.name, 26)}  ${fmtTokens(b.tokens)} (${pct(b.tokens, max)}%)`, 'dim'))
  }
  for (const r of s.rateLimits) {
    lines.push(line(`${r.kind.replace(/_/g, ' ')} limit ${Math.round(r.percentUsed)}%`, r.percentUsed >= 90 ? 'red' : 'dim'))
  }
  return lines
}

/**
 * The details of one node, as its pop-up shows them: 'core', 's-<station>' or
 * 'a-<agent>'. Undefined for a key that names nothing in the session.
 */
export function nodeDetails(key: string, input: DetailInput): PopLine[] | undefined {
  if (key === 'core') return coreLines(input.session)
  if (key.startsWith('s-')) {
    const st = STATIONS.find(x => `s-${x.id}` === key)
    return st ? stationLines(st.id, input) : undefined
  }
  const a = input.agents.find(x => agentKey(x.id) === key)
  return a ? agentLines(a, input) : undefined
}

// ---------------------------------------------------------------- drawing

function backdrop(g: Layout): string {
  const contours = [0.39, 0.62, 0.84]
    .map(
      f =>
        `<ellipse cx="${r1(g.cx)}" cy="${r1(g.cy)}" rx="${r1(g.rx * f)}" ry="${r1(g.ry * f)}" fill="none" ` +
        `stroke="${c('line')}" stroke-width="0.7" stroke-dasharray="2 5" opacity="0.45"/>`,
    )
    .join('')
  return `<rect width="${g.w}" height="${g.h}" rx="12" fill="${c('ground')}"/>${contours}`
}

function spokes(g: Layout, t: Tally): string {
  const core = coreOf(g)
  return STATIONS.map(s => {
    const p = stationAt(g, s.id)
    const from = toward(core, p, CORE_R + 8)
    const to = toward(p, core, ST_R + 2)
    const use = Math.min(1, Math.log2(1 + (t[s.id]?.count ?? 0)) / 7)
    const seg = `x1="${r1(from.x)}" y1="${r1(from.y)}" x2="${r1(to.x)}" y2="${r1(to.y)}"`
    const width = r1(1 + use * 2.6)
    const base = `<line ${seg} stroke="${c('spoke')}" stroke-width="${width}" stroke-linecap="round"/>`
    if (use <= 0) return base
    const tone = s.id === 'memory' ? c('teal') : c('accent')
    return base + `<line ${seg} stroke="${tone}" stroke-width="${width}" stroke-linecap="round" opacity="${r1(use * 0.55)}"/>`
  }).join('')
}

function pulses(g: Layout, events: readonly LogEvent[], now: number): string {
  const out: string[] = []
  const lanes = new Map<string, number>()
  const core = coreOf(g)
  // Only the latest calls fly: a burst would otherwise swell the document.
  for (const e of events.slice(-MAX_PULSES)) {
    if (e.loop !== 'main' || e.kind !== 'tool' || !e.station) continue
    const p = stationAt(g, e.station)
    const age = now - e.t
    const from = toward(core, p, CORE_R + 6)
    const to = toward(p, core, ST_R)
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

function route(g: Layout, events: readonly LogEvent[], now: number): string {
  const stops: { station: StationId; t: number }[] = []
  for (const e of events) {
    if (e.loop !== 'main' || e.kind !== 'tool' || !e.station || now - e.t >= 60_000) continue
    if (stops[stops.length - 1]?.station !== e.station) stops.push({ station: e.station, t: e.t })
  }
  const tail = stops.slice(-8)
  const core = coreOf(g)
  const out: string[] = []
  for (let i = 1; i < tail.length; i++) {
    const a = stationAt(g, tail[i - 1]!.station)
    const b = stationAt(g, tail[i]!.station)
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    const ctrl = toward(mid, core, Math.hypot(mid.x - core.x, mid.y - core.y) * 0.45)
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

function stations(g: Layout, t: Tally, now: number): string {
  return STATIONS.map(s => {
    const p = stationAt(g, s.id)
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
    const x = r1(p.x)
    const y = r1(p.y)
    const count = n?.count ?? 0
    // A station never used this session sits back, so the used ones read first.
    const parts: string[] = [`<g id="n-s-${s.id}"${count === 0 ? ' opacity="0.55"' : ''}>`]
    if (running) {
      parts.push(
        `<circle cx="${x}" cy="${y}" r="32" fill="${c('accent')}" opacity="0.16"/>`,
        `<circle cx="${x}" cy="${y}" r="${ST_R}" fill="none" stroke="${c('accent')}" stroke-width="1">` +
          `<animate attributeName="r" values="${ST_R};${ST_R + 15}" dur="1.4s" repeatCount="indefinite"/>` +
          `<animate attributeName="opacity" values="0.9;0" dur="1.4s" repeatCount="indefinite"/></circle>`,
        `<path d="${arc(p.x, p.y, 26, 0.18)}" fill="none" stroke="${c('accent')}" stroke-width="2.2" stroke-linecap="round">` +
          `<animateTransform attributeName="transform" type="rotate" from="0 ${x} ${y}" ` +
          `to="360 ${x} ${y}" dur="6s" repeatCount="indefinite"/></path>`,
      )
    } else if (sinceUse < 3200) {
      parts.push(
        `<circle cx="${x}" cy="${y}" r="32" fill="${c('accent')}" opacity="0">` +
          `<animate attributeName="opacity" values="0.3;0" dur="3.2s" begin="${begin(sinceUse)}" fill="freeze"/></circle>`,
      )
    }
    parts.push(
      `<circle cx="${x}" cy="${y}" r="${ST_R}" fill="${c('raised')}" ` +
        `stroke="${hasError ? c('red') : running ? c('accent') : c('line')}" stroke-width="1.2"/>`,
      `<path transform="translate(${x},${y})" d="${ICONS[s.id]}" fill="none" stroke="${glyph}" ` +
        `stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`,
      label(p.x, p.y + 36, s.label, 11.5, running || sinceUse < 3200 ? c('bone') : c('ash')),
    )
    if (count > 0) parts.push(label(p.x, p.y + 48, String(count), 10, c('dim')))
    if (n && n.errors > 0 && hasError) {
      parts.push(
        `<circle cx="${r1(p.x - 16)}" cy="${r1(p.y - 16)}" r="7.5" fill="${c('red')}"/>` +
          `<text x="${r1(p.x - 16)}" y="${r1(p.y - 13)}" text-anchor="middle" font-size="9" font-weight="600" fill="${c('ground')}">` +
          `${n.errors > 99 ? '99+' : n.errors}</text>`,
      )
    }
    if ((n?.running ?? 0) > 1) {
      parts.push(
        `<rect x="${r1(p.x + 9)}" y="${r1(p.y - 24)}" width="18" height="12" rx="6" fill="${c('accent')}"/>` +
          `<text x="${r1(p.x + 18)}" y="${r1(p.y - 15)}" text-anchor="middle" font-size="9" font-weight="600" fill="${c('ground')}">` +
          `×${n!.running}</text>`,
      )
    }
    parts.push(hit(p, 30), '</g>')
    return parts.join('')
  }).join('')
}

function core(g: Layout, s: MapSession, now: number, name: string, isBusy: boolean): string {
  const { cx, cy } = g
  const X = r1(cx)
  const Y = r1(cy)
  const tone = c(fillTone(s.contextPct))
  const breath = isBusy ? '1.6s' : '4.8s'
  const modelHot = s.prevModel !== undefined && now - s.modelChangedAt < 8000
  const parts = [
    `<g id="n-core">`,
    `<circle cx="${X}" cy="${Y}" r="43" fill="${c('accent')}" opacity="0.05">` +
      `<animate attributeName="r" values="43;53;43" dur="${breath}" repeatCount="indefinite"/>` +
      `<animate attributeName="opacity" values="0.05;0.12;0.05" dur="${breath}" repeatCount="indefinite"/></circle>`,
    `<circle cx="${X}" cy="${Y}" r="${CORE_R}" fill="${c('raised')}" stroke="${isBusy ? c('accent') : c('line')}" stroke-width="1.3"/>`,
    `<circle cx="${X}" cy="${Y}" r="46" fill="none" stroke="${c('spoke')}" stroke-width="2.2"/>`,
    `<path d="${arc(cx, cy, 46, s.contextPct / 100)}" fill="none" stroke="${tone}" stroke-width="2.2" stroke-linecap="round"/>`,
    label(cx, cy - 17, `${s.contextPct}%`, 10, c(s.contextPct >= 70 ? fillTone(s.contextPct) : 'ash'), 600),
    label(cx, cy + 4, name, name.length > 7 ? 11 : 13, c('bone'), 600),
    label(cx, cy + 17, modelShort(s.model), 9, modelHot ? c('hot') : c('ash')),
    hit({ x: cx, y: cy }, 48),
    '</g>',
  ]
  const ring = (age: number, ringTone: string, to: number, dur: number) =>
    age >= 0 && age < dur
      ? `<circle cx="${X}" cy="${Y}" r="${CORE_R}" fill="none" stroke="${ringTone}" stroke-width="1.2" opacity="0">` +
        `<animate attributeName="r" values="${CORE_R};${to}" dur="${sec(dur)}" begin="${begin(age)}" fill="freeze"/>` +
        `<animate attributeName="opacity" values="0.9;0" dur="${sec(dur)}" begin="${begin(age)}" fill="freeze"/></circle>`
      : ''
  parts.push(ring(now - s.answeredAt, c('bone'), 78, 1100))
  parts.push(ring(now - s.compactedAt, c('teal'), 90, 1800))
  if (modelHot) parts.push(ring(now - s.modelChangedAt, c('hot'), 70, 1200))
  return parts.join('')
}

/** Agents in tree order, so a child sits beside its parent in the band. */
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

/** A curve from a to b that leaves and arrives along the band's axis. */
function tetherPath(g: Layout, a: Pt, b: Pt, isSibling: boolean): string {
  if (isSibling) {
    // Parent and child side by side: a short arch over the gap.
    const bow = g.side === 'right' ? { x: 18, y: 0 } : { x: 0, y: -18 }
    const mx = (a.x + b.x) / 2 + bow.x
    const my = (a.y + b.y) / 2 + bow.y
    return `M${r1(a.x)},${r1(a.y)} Q${r1(mx)},${r1(my)} ${r1(b.x)},${r1(b.y)}`
  }
  if (g.side === 'right') {
    const mx = (a.x + b.x) / 2
    return `M${r1(a.x)},${r1(a.y)} C${r1(mx)},${r1(a.y)} ${r1(mx)},${r1(b.y)} ${r1(b.x)},${r1(b.y)}`
  }
  const my = (a.y + b.y) / 2
  return `M${r1(a.x)},${r1(a.y)} C${r1(a.x)},${r1(my)} ${r1(b.x)},${r1(my)} ${r1(b.x)},${r1(b.y)}`
}

function satellites(g: Layout, input: MapInput, shown: readonly { node: AgentNode; depth: number }[], pops: Pop[]): string {
  const { events, now, isDetailed } = input
  const at = new Map<string, Pt>()
  shown.forEach(({ node }, i) => {
    const slot = g.slots[i]
    if (slot) at.set(node.id, slot)
  })
  const hub = stationAt(g, 'agents')
  const recent = new Map<string, LogEvent>()
  for (const e of events) if (e.loop !== 'main' && e.kind === 'tool' && now - e.t < 1200) recent.set(e.loop, e)

  const out: string[] = []
  for (const { node: a, depth } of shown) {
    const p = at.get(a.id)
    if (!p) continue
    const parent = a.parentId ? at.get(a.parentId) : undefined
    const live = isLive(a)
    const age = a.endTime ? now - a.endTime : 0
    const fade = live ? 1 : Math.max(0.3, 1 - age / 60_000)
    const r = Math.max(11, SAT_R - depth * 2)
    const fill = pct(a.tokenCount, a.window)
    const isBurning = burnRisk(a) !== undefined
    const edge =
      a.status === 'failed' || a.status === 'stopped'
        ? c('red')
        : a.status === 'completed'
          ? c('teal')
          : live
            ? c('accent')
            : c('line')

    let tether: string
    if (parent) {
      const sameLine = g.side === 'right' ? Math.abs(parent.x - p.x) < 1 : Math.abs(parent.y - p.y) < 1
      const from = toward(parent, p, r + 6)
      const to = toward(p, parent, r + 6)
      tether = tetherPath(g, sameLine ? from : { x: parent.x, y: parent.y + (g.side === 'right' ? 0 : r + 4) }, sameLine ? to : { x: p.x, y: p.y - (g.side === 'right' ? 0 : r + 4) }, sameLine)
    } else {
      const start = g.side === 'right' ? { x: hub.x + ST_R, y: hub.y } : { x: hub.x, y: hub.y + ST_R }
      const end = g.side === 'right' ? { x: p.x - r - 4, y: p.y } : { x: p.x, y: p.y - r - 4 }
      tether = tetherPath(g, start, end, false)
    }

    out.push(`<g id="n-${agentKey(a.id)}" opacity="${r1(fade)}">`)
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
      for (const s of STATIONS) {
        const count = a.tally[s.id]?.count ?? 0
        if (count === 0) continue
        const ang = (g.angles[s.id] * Math.PI) / 180
        const lit = ev?.station === s.id
        out.push(
          `<circle cx="${r1(p.x + (r + 11) * Math.cos(ang))}" cy="${r1(p.y + (r + 11) * Math.sin(ang))}" ` +
            `r="${r1(1.2 + Math.min(2, Math.log2(1 + count) / 2))}" fill="${lit ? c('hot') : c('ash')}" ` +
            `opacity="${lit ? 1 : 0.7}"/>`,
        )
      }
    }
    if (!live) {
      out.push(
        `<text x="${r1(p.x + r - 1)}" y="${r1(p.y - r + 5)}" font-size="9" fill="${edge}" text-anchor="middle">` +
          `${a.status === 'completed' ? '✓' : '×'}</text>`,
      )
    }
    const ly = p.y + r + 16
    out.push(
      label(p.x, ly, shortLabel(a.description || a.type), 9.5, live ? c('bone') : c('ash')),
      label(p.x, ly + 12, `${fmtTokens(a.tokenCount)} · ${fmtUsd(a.usd)}`, 9, c('dim')),
      hit(p, r + 12),
      '</g>',
    )
    pops.push(agentPop(a, p, r + 8, input))
  }
  return out.join('')
}

function shortLabel(s: string): string {
  // About 13 characters fit the room each agent has at 9.5 px.
  const words = s.trim().split(/\s+/).slice(0, 2).join(' ')
  return words.length > 13 ? `${words.slice(0, 12)}…` : words
}

/** The agents the map draws, in band order. */
export function shownAgents(agents: readonly AgentNode[], now: number): { node: AgentNode; depth: number }[] {
  return orderAgents(pruneAgents(agents, now))
}

/** A minimised widget: the core and its context ring, nothing else. */
function glance(input: MapInput): string {
  const size = 120
  const g: Layout = { ...layout(MIN_W, MIN_H, 0), w: size, h: size, cx: size / 2, cy: size / 2 }
  const isBusy = input.events.some(e => e.status === 'running') || input.agents.some(a => a.status === 'running')
  const live = input.agents.filter(isLive).length
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">` +
    `<style>${themeStyle()}</style><rect width="${size}" height="${size}" rx="12" fill="${c('ground')}"/>` +
    core(g, input.session, input.now, input.name ?? 'CLAUDE', isBusy) +
    (live ? label(size / 2, size - 6, `${live} agent${live === 1 ? '' : 's'}`, 9, c('accent')) : '') +
    `</svg>`
  )
}

/** The whole map. */
export function drawMap(input: MapInput): string {
  if (input.isGlance) return glance(input)
  const shown = shownAgents(input.agents, input.now)
  const g = layout(input.width, input.height, shown.length)
  const visible = shown.slice(0, g.slots.length)
  const isBusy = input.events.some(e => e.status === 'running') || input.agents.some(a => a.status === 'running')
  const pops: Pop[] = []
  const body = [
    backdrop(g),
    route(g, input.events, input.now),
    spokes(g, input.tally),
    pulses(g, input.events, input.now),
    stations(g, input.tally, input.now),
    satellites(g, input, visible, pops),
    core(g, input.session, input.now, input.name ?? 'CLAUDE', isBusy),
  ]
  if (shown.length > visible.length) {
    body.push(label(g.w - 44, g.h - 10, `+${shown.length - visible.length} more`, 9, c('dim')))
  }
  pops.unshift(corePop(g, input.session))
  for (const s of STATIONS) pops.push(stationPop(g, s.id, input))
  // The Details view hovers pop-ups; the Map view rings its selected node and
  // shows the details below the map, outside the redrawn frame.
  const pop = input.isDetailed ? popups(g, pops) : { svg: '', css: '' }
  const chosen = input.isDetailed ? undefined : pops.find(p => p.key === input.selected)
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r1(g.w)} ${r1(g.h)}" ` +
    `width="${r1(g.w)}" height="${r1(g.h)}" preserveAspectRatio="xMidYMid meet">` +
    `<style>${themeStyle()}${pop.css}</style>${body.join('')}${chosen ? selectionRing(chosen) : ''}${pop.svg}</svg>`
  )
}
