import { describe, expect, test } from 'claude-code/testing'

import type { AgentNode, FileTouch, LogEvent, MapSession } from '../types'
import { STATIONS } from './classify'
import { MIN_H, MIN_W, agentKey, drawMap, layout, nodeDetails, shownAgents } from './draw-map'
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

describe('the selected node', () => {
  const rings = (svg: string) => svg.match(/<circle id="sel-[^"]*"/g) ?? []

  test('the Map view has no pop-ups, the Details view keeps them', () => {
    const simple = drawMap(input({ isDetailed: false, agents: agents(2) }))
    expect(simple).not.toContain('class="pop"')
    const detailed = drawMap(input({ isDetailed: true, agents: agents(2) }))
    expect(detailed).toContain('<g id="p-core" class="pop"')
    expect(detailed).toContain('<g id="p-s-files" class="pop"')
    expect(detailed).not.toContain('pinned')
  })

  test('a selected core or station gets a ring in the Map view only', () => {
    expect(drawMap(input({ isDetailed: false, selected: 'core' }))).toContain('id="sel-core"')
    expect(drawMap(input({ isDetailed: false, selected: 's-files' }))).toContain('id="sel-s-files"')
    expect(rings(drawMap(input({ isDetailed: true, selected: 'core' })))).toHaveLength(0)
  })

  test('a selected agent on the map gets exactly one ring', () => {
    const key = agentKey('a1')
    const svg = drawMap(input({ isDetailed: false, agents: agents(4), selected: key }))
    expect(svg.match(new RegExp(`id="sel-${key}"`, 'g'))).toHaveLength(1)
    expect(rings(svg)).toHaveLength(1)
  })

  test('an unknown or missing selection draws no ring', () => {
    for (const selected of ['none', 'bogus', 'a-missing', undefined]) {
      expect(rings(drawMap(input({ isDetailed: false, agents: agents(2), selected })))).toHaveLength(0)
    }
  })

  test('nodeDetails gives the pop-up lines for the core, a station and an agent', () => {
    const list = agents(2)
    const all = input({ agents: list })
    for (const key of ['core', 's-files', agentKey('a0')]) {
      const lines = nodeDetails(key, all)
      expect(lines?.length).toBeGreaterThan(0)
      expect(lines![0]!.bold).toBe(true)
    }
    expect(nodeDetails('core', all)![0]!.text).toContain('context 25%')
    expect(nodeDetails(agentKey('a0'), all)![0]!.text).toBe('Task number 0')
    expect(nodeDetails('bogus', all)).toBeUndefined()
    expect(nodeDetails('a-missing', all)).toBeUndefined()
  })

  test('agentKey drops characters outside [A-Za-z0-9_-]', () => {
    expect(agentKey('ab:c/1')).toBe('a-abc1')
  })
})

describe('design polish', () => {
  test('an agent pop-up in the lower band opens above its node', () => {
    const list = agents(4)
    const shown = shownAgents(list, NOW)
    const g = layout(560, 760, shown.length)
    const key = agentKey(shown[0]!.node.id)
    const svg = drawMap(input({ width: 560, height: 760, agents: list, isDetailed: true }))
    const group = svg.match(new RegExp(`<g id="p-${key}" class="pop">(.*?)</g>`))
    expect(group).not.toBeNull()
    const rect = group![1]!.match(/<rect x="[^"]*" y="([\d.-]+)" width="[^"]*" height="([\d.-]+)"/)
    expect(rect).not.toBeNull()
    const slot = g.slots[0]!
    expect(Number(rect![1]) + Number(rect![2])).toBeLessThanOrEqual(slot.y)
  })

  test('an unused station sits back with no count, a used one does not', () => {
    const idle = drawMap(input({ tally: {} }))
    const idleGroup = idle.match(/<g id="n-s-files"([^>]*)>(.*?)<\/g>/s)
    expect(idleGroup![1]).toContain('opacity="0.55"')
    expect(idleGroup![2]).not.toMatch(/>\d+<\/text>/)

    const used = drawMap(input({ tally: { files: { count: 3, errors: 0, running: 0, lastAt: 0, errorAt: 0 } } }))
    const usedGroup = used.match(/<g id="n-s-files"([^>]*)>(.*?)<\/g>/s)
    expect(usedGroup![1]).not.toContain('opacity')
    expect(usedGroup![2]).toContain('>3</text>')
  })

  test('no text is drawn below 9px', () => {
    const events: LogEvent[] = [
      { id: 'e1', t: NOW - 500, loop: 'main', kind: 'tool', station: 'files', label: 'Read c/notes.md', status: 'error', ms: 40 },
    ]
    const tally = { files: { count: 3, errors: 2, running: 2, lastAt: NOW, errorAt: NOW } }
    for (const [w, h] of SIZES) {
      const svg = drawMap(input({ width: w, height: h, agents: agents(4), events, tally }))
      expect(svg).not.toContain('font-size="8"')
      expect(svg).not.toContain('font-size="8.5"')
    }
  })
})

describe('route trail', () => {
  test('the Map view draws the route between recently used stations, not only the Details view', () => {
    const now = 1_000_000
    const events: LogEvent[] = (['plan', 'shell', 'files'] as const).map((station, i) => ({
      id: `r${i}`,
      t: now - 5000 + i * 1000,
      loop: 'main',
      kind: 'tool',
      station,
      label: station,
      status: 'done',
      ms: 50,
    }))
    const input: MapInput = {
      now,
      width: 560,
      height: 600,
      session,
      tally: {},
      events,
      agents: [],
      files: [],
      isDetailed: false,
    }
    // Two legs: plan to shell, then shell to files, each a quadratic curve.
    const legs = (drawMap(input).match(/<path d="M[\d.,-]+ Q/g) ?? []).length
    expect(legs).toBe(2)
    expect((drawMap({ ...input, isDetailed: true }).match(/<path d="M[\d.,-]+ Q/g) ?? []).length).toBe(2)
  })
})
