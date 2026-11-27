import { describe, expect, test } from 'claude-code/testing'

import type { AgentNode, FileTouch, LogEvent, MapSession } from '../types'
import { STATIONS } from './classify'
import { MIN_H, MIN_W, drawMap, layout, shownAgents } from './draw-map'
import type { MapInput } from './draw-map'
import { AGENT_LINGER, newAgent } from './model'

const SIZES: [number, number][] = [
  [560, 760],
  [900, 480],
  [340, 340],
  [1200, 400],
  [400, 1200],
]
const COUNTS = [0, 1, 4, 20]

const session: MapSession = {
  now: 0,
  model: 'claude-opus-5-5',
  modelChangedAt: 0,
  contextTokens: 50_000,
  window: 200_000,
  contextPct: 25,
  usd: 1.2,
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

const NOW = 1_000_000

const agents = (n: number, over: Partial<AgentNode> = {}): AgentNode[] =>
  Array.from({ length: n }, (_, i) =>
    newAgent(`a${i}`, `explore-${i + 1}`, { description: `Task number ${i}`, type: 'Explore', startTime: NOW - 1000 + i, ...over }, NOW),
  )

const input = (over: Partial<MapInput> = {}): MapInput => ({
  now: NOW,
  width: 900,
  height: 600,
  session,
  tally: {},
  events: [],
  agents: [],
  files: [],
  isDetailed: true,
  ...over,
})

const stationPoint = (g: ReturnType<typeof layout>, id: (typeof STATIONS)[number]['id']) => {
  const a = (g.angles[id] * Math.PI) / 180
  return { x: g.cx + g.rx * Math.cos(a), y: g.cy + g.ry * Math.sin(a) }
}

describe('layout', () => {
  for (const [w, h] of SIZES) {
    for (const n of COUNTS) {
      test(`keeps everything inside the drawing at ${w}x${h} with ${n} agents`, () => {
        const g = layout(w, h, n)
        expect(g.w).toBeGreaterThanOrEqual(Math.max(w, MIN_W))
        expect(g.h).toBeGreaterThanOrEqual(Math.max(h, MIN_H))
        expect(g.slots.length).toBeLessThanOrEqual(n)
        for (const s of STATIONS) {
          const p = stationPoint(g, s.id)
          expect(p.x).toBeGreaterThanOrEqual(0)
          expect(p.x).toBeLessThanOrEqual(g.w)
          expect(p.y).toBeGreaterThanOrEqual(0)
          expect(p.y).toBeLessThanOrEqual(g.h)
        }
        for (const p of g.slots) {
          expect(p.x).toBeGreaterThanOrEqual(0)
          expect(p.x).toBeLessThanOrEqual(g.w)
          expect(p.y).toBeGreaterThanOrEqual(0)
          expect(p.y).toBeLessThanOrEqual(g.h)
        }
      })
    }
  }

  test('a wide drawing puts the agents to the right of the ring', () => {
    const g = layout(900, 480, 4)
    expect(g.side).toBe('right')
    expect(g.slots.length).toBeGreaterThan(0)
    for (const p of g.slots) expect(p.x).toBeGreaterThan(g.cx)
    expect(g.angles.agents).toBe(0)
  })

  test('a tall drawing puts the agents below the ring', () => {
    const g = layout(560, 760, 4)
    expect(g.side).toBe('bottom')
    expect(g.slots.length).toBeGreaterThan(0)
    for (const p of g.slots) expect(p.y).toBeGreaterThan(g.cy + g.ry)
    expect(g.angles.agents).toBe(90)
  })

  test('no two slots overlap', () => {
    for (const [w, h] of SIZES) {
      const g = layout(w, h, 20)
      for (let i = 0; i < g.slots.length; i++) {
        for (let j = i + 1; j < g.slots.length; j++) {
          const a = g.slots[i]!
          const b = g.slots[j]!
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(70)
        }
      }
    }
  })
})

describe('drawMap', () => {
  test('emits a pop-up for the core, each station and each drawn agent', () => {
    const svg = drawMap(input({ agents: agents(4) }))
    expect(svg.match(/id="p-a-/g)).toHaveLength(4)
    expect(svg).toContain('id="p-core"')
    for (const s of STATIONS) expect(svg).toContain(`id="p-s-${s.id}"`)
    expect(svg).toContain('svg:has(#n-core:hover) #p-core')
  })

  test('shows only short labels, never a full path', () => {
    const events: LogEvent[] = [
      { id: 'e1', t: NOW - 500, loop: 'main', kind: 'tool', station: 'files', label: 'Read c/notes.md', status: 'done', ms: 40 },
    ]
    const files: FileTouch[] = [{ label: 'c/notes.md', reads: 1, edits: 0, lastAt: NOW }]
    const svg = drawMap(input({ events, files }))
    expect(svg).toContain('c/notes.md')
    expect(svg).not.toContain('/a/b/c/notes.md')
  })

  for (const [w, h] of [
    [1200, 900],
    [340, 340],
  ] as const) {
    test(`stays under 131072 characters with 20 agents, 300 events and 20 files at ${w}x${h}`, () => {
      const events: LogEvent[] = Array.from({ length: 300 }, (_, i) => ({
        id: `e${i}`,
        t: NOW - 300 + i,
        loop: i % 2 ? 'main' : `a${i % 20}`,
        kind: 'tool',
        station: STATIONS[i % STATIONS.length]!.id,
        label: `Read dir/file${i}.ts`,
        status: 'done',
        ms: 50,
      }))
      const files: FileTouch[] = Array.from({ length: 20 }, (_, i) => ({ label: `dir/file${i}.ts`, reads: i, edits: 1, lastAt: NOW }))
      const svg = drawMap(input({ width: w, height: h, agents: agents(20), events, files }))
      expect(svg.length).toBeLessThan(131_072)
    })
  }

  test('a glance is a 120 wide core with no station pop-ups', () => {
    const svg = drawMap(input({ isGlance: true, agents: agents(2) }))
    expect(svg).toContain('width="120"')
    expect(svg).not.toContain('id="p-s-')
  })
})

describe('shownAgents', () => {
  test('drops a finished agent past the linger time but keeps it for a live child', () => {
    const old = agents(1, { status: 'completed', endTime: NOW - AGENT_LINGER - 1000 })
    expect(shownAgents(old, NOW)).toHaveLength(0)
    const child = newAgent('kid', 'explore-2', { parentId: 'a0', status: 'running' }, NOW)
    const ids = shownAgents([...old, child], NOW).map(s => s.node.id)
    expect(ids).toEqual(['a0', 'kid'])
  })
})
