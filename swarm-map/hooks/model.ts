// Pure reducers and formatters: no `$`, so tests can drive them directly.
import type { AgentNode, AgentState, FileTouch, LogEvent, StationId, Tally } from '../types'
import { clip } from './classify'

export const MAX_EVENTS = 300
export const MAX_FILES = 20
/** How long a finished agent stays on the map, in ms. */
export const AGENT_LINGER = 60_000
/** `tokenSamples` are taken about this far apart, in ms. */
export const SAMPLE_PERIOD = 5_000

export function pushEvent(list: readonly LogEvent[], ev: LogEvent): LogEvent[] {
  // Never drop a running call to make room.
  const next = [...list, ev]
  while (next.length > MAX_EVENTS) {
    const i = next.findIndex(e => e.status !== 'running')
    next.splice(i < 0 ? 0 : i, 1)
  }
  return next
}

export function patchEvent(list: readonly LogEvent[], id: string, patch: Partial<LogEvent>): LogEvent[] {
  return list.map(e => (e.id === id ? { ...e, ...patch } : e))
}

export function bumpTally(
  t: Tally,
  station: StationId,
  change: { start?: boolean; end?: boolean; error?: boolean },
  now: number,
): Tally {
  const was = t[station] ?? { count: 0, errors: 0, running: 0, lastAt: 0, errorAt: 0 }
  return {
    ...t,
    [station]: {
      count: was.count + (change.start ? 1 : 0),
      errors: was.errors + (change.error ? 1 : 0),
      running: Math.max(0, was.running + (change.start ? 1 : 0) - (change.end ? 1 : 0)),
      lastAt: now,
      errorAt: change.error ? now : was.errorAt,
    },
  }
}

export function touchFile(list: readonly FileTouch[], label: string, isEdit: boolean, now: number): FileTouch[] {
  const was = list.find(f => f.label === label)
  const one: FileTouch = {
    label,
    reads: (was?.reads ?? 0) + (isEdit ? 0 : 1),
    edits: (was?.edits ?? 0) + (isEdit ? 1 : 0),
    lastAt: now,
  }
  return [one, ...list.filter(f => f.label !== label)]
    .sort((a, b) => b.reads + b.edits * 2 - (a.reads + a.edits * 2) || b.lastAt - a.lastAt)
    .slice(0, MAX_FILES)
}

/** What `$.agent.list()` gives, narrowed to the fields the map reads. */
export type AgentReading = {
  id: string
  description: string
  type: string
  status: string
  parentId?: string
  label: string
  startTime: number
  model?: string
  effort?: unknown
  contextWindowSize?: number
  tokenCount: number
  tokenSamples: readonly number[]
  usage?: readonly {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens: number
    cache_creation_input_tokens: number
  }[]
  cost?: { usd: number }
}

const LIVE: ReadonlySet<AgentState> = new Set(['pending', 'running', 'waiting', 'idle'])
export const isLive = (a: Pick<AgentNode, 'status'>) => LIVE.has(a.status)

function normaliseStatus(s: string): AgentState {
  if (s === 'killed') return 'stopped'
  if (s === 'pending' || s === 'running' || s === 'waiting' || s === 'idle' || s === 'completed' || s === 'failed') {
    return s
  }
  return 'running'
}

export function newAgent(id: string, tag: string, fields: Partial<AgentNode>, now: number): AgentNode {
  return {
    id,
    tag,
    description: '',
    type: 'agent',
    status: 'running',
    startTime: now,
    tokenCount: 0,
    window: 200_000,
    samples: [],
    label: '',
    tools: 0,
    tally: {},
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    warned: false,
    ...fields,
  }
}

type UsageKey = 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'

/** Fold a `$.agent.list()` reading into the nodes, keeping what only events know. */
export function mergeAgents(
  nodes: readonly AgentNode[],
  readings: readonly AgentReading[],
  now: number,
  nextTag: (type: string, n: number) => string = tagFor,
): AgentNode[] {
  const byId = new Map(nodes.map(n => [n.id, n]))
  for (const r of readings) {
    const was = byId.get(r.id) ?? newAgent(r.id, nextTag(r.type, byId.size + 1), {}, r.startTime || now)
    const sum = (k: UsageKey) => (r.usage ?? []).reduce((acc, u) => acc + (u[k] ?? 0), 0)
    const status = normaliseStatus(r.status)
    const effort =
      typeof r.effort === 'string' ? r.effort : typeof r.effort === 'number' ? String(r.effort) : was.effort
    byId.set(r.id, {
      ...was,
      description: r.description ? clip(r.description, 60) : was.description,
      type: r.type || was.type,
      parentId: r.parentId ?? was.parentId,
      status,
      endTime: LIVE.has(status) ? undefined : (was.endTime ?? now),
      label: r.label ? clip(r.label, 72) : was.label,
      startTime: r.startTime || was.startTime,
      model: r.model ?? was.model,
      effort,
      window: r.contextWindowSize ?? was.window,
      tokenCount: r.tokenCount,
      samples: [...r.tokenSamples],
      usd: r.cost?.usd ?? was.usd,
      input: sum('input_tokens'),
      output: sum('output_tokens'),
      cacheRead: sum('cache_read_input_tokens'),
      cacheWrite: sum('cache_creation_input_tokens'),
    })
  }
  return [...byId.values()]
}

/** A short tag for the log, numbered in the order agents appear: `explore-3`. */
export function tagFor(type: string, n: number): string {
  const base = type.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 10) || 'agent'
  return `${base}-${n}`
}

/** The most agents kept for the session; the oldest finished go first. */
export const MAX_AGENTS_KEPT = 60

export function capAgents(nodes: readonly AgentNode[], max = MAX_AGENTS_KEPT): AgentNode[] {
  if (nodes.length <= max) return [...nodes]
  const done = nodes.filter(n => !isLive(n)).sort((a, b) => (a.endTime ?? 0) - (b.endTime ?? 0))
  const drop = new Set(done.slice(0, nodes.length - max).map(n => n.id))
  return nodes.filter(n => !drop.has(n.id))
}

/**
 * Seconds until a live agent fills its window, when that is soon enough to
 * warn about: it is past half full, has a few readings, and has under two
 * minutes left at its recent rate. Undefined otherwise.
 */
export function burnRisk(a: { status: AgentState; samples: readonly number[]; window: number; tokenCount: number }): number | undefined {
  if (!isLive(a) || a.samples.length < 3 || a.tokenCount < a.window * 0.5) return undefined
  const left = secondsToFull(a.samples, a.window)
  return left !== undefined && left < 120 ? left : undefined
}

/** The agents the map shows: live ones, recently finished ones, and their parents. */
export function pruneAgents(nodes: readonly AgentNode[], now: number, linger = AGENT_LINGER): AgentNode[] {
  const keep = new Set(nodes.filter(n => isLive(n) || now - (n.endTime ?? now) < linger).map(n => n.id))
  for (const n of nodes) if (keep.has(n.id) && n.parentId) keep.add(n.parentId)
  return nodes.filter(n => keep.has(n.id))
}

/**
 * Seconds until the agent fills its window at its recent burn rate, or
 * undefined when it is not growing. Uses the last few samples only.
 */
export function secondsToFull(
  samples: readonly number[],
  window: number,
  period = SAMPLE_PERIOD,
): number | undefined {
  const recent = samples.slice(-4)
  if (recent.length < 2 || window <= 0) return undefined
  const first = recent[0]!
  const last = recent[recent.length - 1]!
  const perSecond = (last - first) / (((recent.length - 1) * period) / 1000)
  if (perSecond <= 0) return undefined
  return Math.max(0, (window - last) / perSecond)
}

export type LogRow = { event: LogEvent; folded: number }

function matches(e: LogEvent, filter: string): boolean {
  if (filter === 'all') return true
  if (filter === 'main') return e.loop === 'main'
  if (filter === 'errors') return e.status === 'error' || e.kind === 'warn'
  return e.loop === filter
}

/** Filter the log and fold finished calls in a row at the same station. */
export function foldLog(list: readonly LogEvent[], filter: string): LogRow[] {
  const rows: LogRow[] = []
  for (const e of list) {
    if (!matches(e, filter)) continue
    const prev = rows[rows.length - 1]
    const folds =
      prev !== undefined &&
      e.kind === 'tool' &&
      prev.event.kind === 'tool' &&
      e.status === 'done' &&
      prev.event.status === 'done' &&
      prev.event.station === e.station &&
      prev.event.loop === e.loop
    if (folds) rows[rows.length - 1] = { event: e, folded: prev.folded + 1 }
    else rows.push({ event: e, folded: 0 })
  }
  return rows
}

export function fmtTokens(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '-'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 9_950) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.round(n))
}

export function fmtUsd(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '-'
  if (n === 0) return '$0'
  if (n < 0.01) return '<$0.01'
  return `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`
}

export function fmtMs(ms: number | undefined): string {
  if (ms === undefined) return '-'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`
  const m = Math.floor(s / 60)
  return `${m}m ${Math.round(s % 60)}s`
}

export function pct(part: number, whole: number): number {
  return whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0
}
