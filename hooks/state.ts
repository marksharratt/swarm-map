// Starting values. The atoms themselves live in register.tsx, where the
// validator can read their plugin and key.
import type { MapSession, UiState } from '../types'

export const EMPTY_SESSION: MapSession = {
  now: 0,
  model: '',
  modelChangedAt: 0,
  contextTokens: 0,
  window: 200_000,
  contextPct: 0,
  usd: 0,
  hasUnknownPrice: false,
  rateLimits: [],
  breakdown: [],
  breakdownMax: 0,
  turnStart: 0,
  turnTokens0: 0,
  turnUsd0: 0,
  turnAgents: 0,
  answeredAt: 0,
  compactedAt: 0,
}

export const DEFAULT_UI: UiState = { view: 'simple', filter: 'all', selected: 'core' }
