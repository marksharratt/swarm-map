import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentNode, FileTouch, LogEvent, StationId, Tally, UiState, ViewMode } from '../types'
import { classify, clip, modelShort } from './classify'
import {
  bumpTally,
  fmtTokens,
  isLive,
  mergeAgents,
  newAgent,
  patchEvent,
  pruneAgents,
  pushEvent,
  secondsToFull,
  touchFile,
} from './model'
import type { AgentReading } from './model'
import { DEFAULT_UI, EMPTY_SESSION } from './state'
import { DetailedView, SimpleView } from './views'
import type { Actions, Elements, Snapshot } from './views'

// Bump a shape tag whenever that value's fields change in types/index.d.ts.
export const events = atom({ plugin: 'swarm-map', key: 'events' }, [] as LogEvent[], { shape: 'events-1' })
export const agents = atom({ plugin: 'swarm-map', key: 'agents' }, [] as AgentNode[], { shape: 'agents-1' })
export const session = atom({ plugin: 'swarm-map', key: 'session' }, EMPTY_SESSION, { shape: 'session-1' })
export const tally = atom({ plugin: 'swarm-map', key: 'tally' }, {} as Tally, { shape: 'tally-1' })
export const files = atom({ plugin: 'swarm-map', key: 'files' }, [] as FileTouch[], { shape: 'files-1' })
export const ui = atom({ plugin: 'swarm-map', key: 'ui' }, DEFAULT_UI, { shape: 'ui-1' })

const PANE = 'swarm-map'
const TITLE = 'Swarm map'
const POLL_MS = 2000
const VIEW_KEY = 'view'

let seq = 0
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`

function tagFor(type: string, n: number): string {
  const base = type.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 10) || 'agent'
  return `${base}-${n}`
}

async function nextTag($: EngineInterface, type: string): Promise<string> {
  let n = 0
  await update($, session, s => {
    n = s.agentSeq + 1
    return { ...s, agentSeq: n }
  })
  return tagFor(type, n)
}

async function log($: EngineInterface, ev: Omit<LogEvent, 'id' | 't'> & { t?: number }): Promise<string> {
  const id = newId(ev.kind)
  await update($, events, list => pushEvent(list, { id, t: Date.now(), ...ev }))
  return id
}

/** Read `$.agent.list()` and fold it in; warn once per agent filling fast. */
async function poll($: EngineInterface): Promise<void> {
  const now = Date.now()
  const list = (await $.agent.list()) as unknown as AgentReading[]
  const known = await read($, agents)
  if (list.length === 0 && !known.some(isLive) && known.length === 0) return

  // Tags for agents first seen here (spawned outside the Agent tool).
  const tags = new Map<string, string>()
  for (const r of list) if (!known.some(k => k.id === r.id)) tags.set(r.id, await nextTag($, r.type))

  const warnings: string[] = []
  await update($, agents, nodes => {
    const merged = mergeAgents(nodes, list, now, () => 'agent')
      .map(n => (tags.has(n.id) && !nodes.some(o => o.id === n.id) ? { ...n, tag: tags.get(n.id)! } : n))
      .map(n => {
        if (n.warned || !isLive(n)) return n
        const left = secondsToFull(n.samples, n.window)
        if (left === undefined || left >= 120) return n
        warnings.push(`${n.tag} (${clip(n.description, 32)}) may fill its context in about ${Math.round(left)} s`)
        return { ...n, warned: true }
      })
    return pruneAgents(merged, now)
  })
  for (const w of warnings) {
    $.ui.toast(w)
    await log($, { loop: 'main', kind: 'warn', label: w, status: 'error' })
  }
  // Keep the clock in the drawing moving while anything runs.
  const busy = (await read($, agents)).some(isLive) || (await read($, events)).some(e => e.status === 'running')
  if (busy) await update($, session, s => ({ ...s, now }))
}

async function refreshBreakdown($: EngineInterface): Promise<void> {
  try {
    const u = await $.session.usage({ breakdown: 'summary' })
    const b = u.context.breakdown
    if (!b) return
    await update($, session, s => ({
      ...s,
      breakdown: b.categories.filter(c => c.tokens > 0).map(c => ({ name: c.name, tokens: c.tokens })),
      breakdownMax: b.rawMaxTokens || b.maxTokens,
    }))
  } catch {
    // The breakdown is a nicety: a session without one keeps the bars it had.
  }
}

/** After a main-loop step: note a model change and the tokens the step added. */
async function noteStep(
  $: EngineInterface,
  model: string,
  u: { input_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number } | null,
): Promise<void> {
  const now = Date.now()
  const before = await read($, session)
  const change = before.model && before.model !== model ? { from: before.model, to: model } : undefined
  await update($, session, s =>
    change ? { ...s, prevModel: s.model, model, modelChangedAt: now } : { ...s, model: s.model || model },
  )
  if (change) {
    await log($, { loop: 'main', kind: 'model', label: `${modelShort(change.from)} → ${modelShort(change.to)}`, status: 'done' })
  }
  // Tokens this step added, laid on the last finished call before it.
  if (!u) return
  const grew = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens - before.contextTokens
  if (before.contextTokens === 0 || grew <= 0) return
  await update($, events, list => {
    const i = [...list].reverse().findIndex(x => x.loop === 'main' && x.kind === 'tool' && x.tokens === undefined)
    if (i < 0) return list
    const at = list.length - 1 - i
    return list.map((x, j) => (j === at ? { ...x, tokens: grew } : x))
  })
}

// Every hook here observes. Each gating one has a .catch that hands the event
// on unchanged, so a fault in the map can never refuse a tool call or a spawn.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'swarm-map',
      description: 'Open the swarm map pane; add "simple" or "detailed" to pick a view',
    })
    const saved = await $.store.get(VIEW_KEY)
    if (saved === 'simple' || saved === 'detailed') {
      const view: ViewMode = saved
      await update($, ui, (u): UiState => ({ ...u, view }))
    }
    void $.ui.open({ id: PANE, title: TITLE })
    $.clock.every(POLL_MS, () => poll($))
    return next(e)
  })

  on('command.run', { command: 'swarm-map' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'simple' || arg === 'detailed') {
      const view: ViewMode = arg
      await update($, ui, (u): UiState => ({ ...u, view }))
      await $.store.set(VIEW_KEY, arg)
    }
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: `Swarm map opened${arg === 'simple' || arg === 'detailed' ? ` in the ${arg} view` : ''}.` }
  })

  on('tool.call', async ($, e, next) => {
    const now = Date.now()
    const loop = e.agentId ?? 'main'
    const tool = String(e.tool)
    const kind = classify(tool, e as unknown as Record<string, unknown>)
    const station: StationId = kind.station
    const id = e.tool_use_id || newId('call')
    await update($, events, list =>
      pushEvent(list, { id, t: now, loop, kind: 'tool', station, label: kind.label, status: 'running' }),
    )
    if (loop === 'main') await update($, tally, t => bumpTally(t, station, { start: true }, now))
    else {
      await update($, agents, list =>
        list.some(a => a.id === loop)
          ? list.map(a =>
              a.id === loop ? { ...a, tools: a.tools + 1, tally: bumpTally(a.tally, station, { start: true }, now) } : a,
            )
          : list,
      )
    }
    if (kind.file) await update($, files, f => touchFile(f, kind.file!.label, kind.file!.isEdit, now))

    let isError = true
    try {
      const ran = await next(e)
      isError = ran.deny !== undefined || ran.isError === true
      return ran
    } finally {
      const end = Date.now()
      await update($, events, list =>
        patchEvent(list, id, { status: isError ? 'error' : 'done', ms: end - now }),
      )
      if (loop === 'main') await update($, tally, t => bumpTally(t, station, { end: true, error: isError }, end))
      else {
        await update($, agents, list =>
          list.map(a =>
            a.id === loop ? { ...a, tally: bumpTally(a.tally, station, { end: true, error: isError }, end) } : a,
          ),
        )
      }
    }
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || !result.agentId) return result
    const agentId = result.agentId
    const now = Date.now()
    const tag = await nextTag($, e.subagentType)
    await update($, agents, list =>
      list.some(a => a.id === agentId)
        ? list
        : [
            ...list,
            newAgent(
              agentId,
              tag,
              { description: clip(e.description, 60), type: e.subagentType, model: result.model },
              now,
            ),
          ],
    )
    await update($, session, s => ({ ...s, turnAgents: s.turnAgents + 1 }))
    await log($, {
      loop: 'main',
      kind: 'spawn',
      station: 'agents',
      label: `${tag} started: ${clip(e.description, 40)} (${e.subagentType}${result.model ? `, ${modelShort(result.model)}` : ''})`,
      status: 'done',
    })
    return result
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    const now = Date.now()
    const status = e.status === 'completed' ? 'completed' : e.status === 'failed' ? 'failed' : 'stopped'
    const node = (await read($, agents)).find(a => a.id === e.agentId)
    await update($, agents, list =>
      list.map(a => (a.id === e.agentId ? { ...a, status, endTime: a.endTime ?? now } : a)),
    )
    await log($, {
      loop: e.agentId,
      kind: 'report',
      station: 'agents',
      label: `${node?.tag ?? 'agent'} ${status}${node ? ` after ${fmtTokens(node.tokenCount)} tokens` : ''}`,
      status: status === 'completed' ? 'done' : 'error',
      ms: node ? now - node.startTime : undefined,
      usd: node?.usd,
    })
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    await update($, session, s => ({
      ...s,
      contextTokens: e.context.tokens ?? s.contextTokens,
      window: e.context.window || s.window,
      contextPct: e.context.percent ?? s.contextPct,
      usd: e.cost?.usd ?? s.usd,
      hasUnknownPrice: e.cost?.hasUnknownPrice === true,
      rateLimits: e.rateLimits.map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt })),
    }))
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = Date.now()
      await update($, session, s => ({
        ...s,
        now,
        turnStart: now,
        turnTokens0: s.contextTokens,
        turnUsd0: s.usd,
        turnAgents: 0,
      }))
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if (e.agentId === undefined) await noteStep($, e.model, result.usage)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const now = Date.now()
    const s = await read($, session)
    await update($, session, x => ({ ...x, answeredAt: now, now }))
    const grew = s.contextTokens - s.turnTokens0
    const spent = s.usd - s.turnUsd0
    const why = e.reason === 'answer' ? 'Answered' : e.reason === 'aborted' ? 'Interrupted' : 'Ended'
    await log($, {
      loop: 'main',
      kind: 'turn',
      label: `${why}${s.turnAgents ? `, ${s.turnAgents} agent${s.turnAgents === 1 ? '' : 's'} started` : ''}`,
      status: e.reason === 'answer' || e.reason === 'aborted' ? 'done' : 'error',
      ms: e.durationMs,
      tokens: grew > 0 ? grew : undefined,
      usd: spent > 0 ? spent : undefined,
    })
    await refreshBreakdown($)
    return result
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      await update($, session, s => ({ ...s, compactedAt: Date.now() }))
      await log($, { loop: 'main', kind: 'compact', label: `Context compacted (${e.trigger})`, status: 'done' })
    }
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    if (e.surface !== 'desktop') {
      const { Text } = table
      return <Text dimColor>The swarm map draws in the Claude desktop app only.</Text>
    }
    const el = table as unknown as Elements
    const snap: Snapshot = {
      now: Date.now(),
      session: await read($, session),
      tally: await read($, tally),
      events: await read($, events),
      agents: await read($, agents),
      files: await read($, files),
      ui: await read($, ui),
    }
    const act: Actions = {
      setView: view => {
        void update($, ui, (u): UiState => ({ ...u, view }))
        void $.store.set(VIEW_KEY, view)
      },
      setFilter: filter => void update($, ui, (u): UiState => ({ ...u, filter })),
      openAgent: agentId => void $.ui.view({ agentId }),
    }
    const cols = e.viewport?.columns ?? 60
    const rows = e.viewport?.rows ?? 40
    return snap.ui.view === 'detailed'
      ? DetailedView(el, snap, act, cols, rows)
      : SimpleView(el, snap, act, cols, rows)
  })
}

