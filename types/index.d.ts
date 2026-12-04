// The swarm-map state contract. Bump an atom's `shape` tag in hooks/state.ts
// whenever a type here changes its fields.

export type StationId =
  | 'files'
  | 'search'
  | 'shell'
  | 'web'
  | 'mcp'
  | 'skills'
  | 'plan'
  | 'memory'
  | 'agents'

export type CallStatus = 'running' | 'done' | 'error'

export type LogKind = 'tool' | 'model' | 'turn' | 'compact' | 'spawn' | 'report' | 'warn'

/** One row of the event log. Labels only, never content. */
export type LogEvent = {
  id: string
  t: number
  /** 'main' or the agent id of the loop it happened in. */
  loop: string
  kind: LogKind
  station?: StationId
  label: string
  status: CallStatus
  ms?: number
  /** Context tokens added, where known. */
  tokens?: number
  /** Estimated dollars added, where known. */
  usd?: number
}

export type AgentState =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'idle'
  | 'completed'
  | 'failed'
  | 'stopped'

export type StationCount = { count: number; errors: number; running: number; lastAt: number; errorAt: number }

export type Tally = Partial<Record<StationId, StationCount>>

export type AgentNode = {
  id: string
  /** Short index used in the log, such as `explore-1`. */
  tag: string
  description: string
  type: string
  model?: string
  effort?: string
  parentId?: string
  status: AgentState
  startTime: number
  endTime?: number
  tokenCount: number
  window: number
  samples: number[]
  usd?: number
  /** The engine's latest progress summary, one line. */
  label: string
  tools: number
  tally: Tally
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  warned: boolean
}

export type RateLimit = { kind: string; percentUsed: number; resetsAt?: string }

export type ContextSlice = { name: string; tokens: number }

export type MapSession = {
  now: number
  model: string
  prevModel?: string
  modelChangedAt: number
  contextTokens: number
  window: number
  contextPct: number
  usd: number
  hasUnknownPrice: boolean
  rateLimits: RateLimit[]
  breakdown: ContextSlice[]
  breakdownMax: number
  turnStart: number
  turnTokens0: number
  turnUsd0: number
  turnAgents: number
  answeredAt: number
  compactedAt: number
}

export type FileTouch = { label: string; reads: number; edits: number; lastAt: number }

export type ViewMode = 'simple' | 'detailed'

export type UiState = {
  view: ViewMode
  /** 'all', 'main', 'errors' or an agent id. */
  filter: string
  /** The node whose details the Map view shows: 'core', 's-<station>' or 'a-<agent>'. */
  selected: string
}

declare module 'claude-code' {
  interface PluginState {
    'swarm-map': {
      events: Shaped<LogEvent[]>
      agents: Shaped<AgentNode[]>
      session: Shaped<MapSession>
      tally: Shaped<Tally>
      files: Shaped<FileTouch[]>
      ui: Shaped<UiState>
    }
  }
}
