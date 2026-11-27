import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { AgentNode, LogEvent } from '../types'
import { drawMap } from './draw-map'
import { newAgent } from './model'
import { EMPTY_SESSION } from './state'

const PANE = {
  plugin: 'swarm-map',
  component: 'Pane',
  requestId: 'swarm-map',
  props: {
    title: 'Swarm map',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

function engine(on: Parameters<TestBody>[1]) {
  on('command.register', () => ({ value: { command: 'swarm-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('agent.list', () => ({ value: [] }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
}

test('the pane draws the map with the tool call in its pop-up on desktop', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Read', file_path: '/a/b/c/notes.md' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Simple view is the map alone: the call shows in the Files pop-up inside it.
  const map = await ui.find({ type: 'Svg' })
  expect(map).toBeDefined()
  expect(JSON.stringify(map)).toContain('Read c/notes.md')
  expect(JSON.stringify(map)).not.toContain('/a/b/c/notes.md')
  await ui.unmount()
})

test('other surfaces get a one-line note', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('desktop app only')
  await ui.unmount()
})

test('the SVG stays under the Svg limit with 20 agents and 300 events', () => {
  const now = 1_000_000
  const agents: AgentNode[] = Array.from({ length: 20 }, (_, i) =>
    newAgent(
      `a${i}`,
      `explore-${i}`,
      {
        description: `Search area number ${i} thoroughly`,
        type: 'Explore',
        parentId: i > 10 ? `a${i - 10}` : undefined,
        tokenCount: 40_000 + i * 1000,
        samples: [1000, 5000, 9000, 20000],
        tally: { files: { count: 3, errors: 0, running: 1, lastAt: now, errorAt: 0 } },
      },
      now - 5000,
    ),
  )
  const stations = ['files', 'search', 'shell', 'web', 'mcp'] as const
  const events: LogEvent[] = Array.from({ length: 300 }, (_, i) => ({
    id: `e${i}`,
    t: now - i * 3,
    loop: i % 2 ? 'main' : `a${i % 20}`,
    kind: 'tool',
    station: stations[i % stations.length]!,
    label: `Read some/file-${i}.ts`,
    status: i % 7 ? 'done' : 'running',
    ms: 120,
  }))
  const tally = { files: { count: 99, errors: 2, running: 3, lastAt: now, errorAt: now } }
  const svg = drawMap({ now, width: 520, height: 600, files: [], session: { ...EMPTY_SESSION, contextPct: 74, model: 'claude-opus-5-5' }, tally, events, agents, isDetailed: true })
  expect(svg.length).toBeLessThan(131_072)
  expect(svg.startsWith('<svg')).toBe(true)
})

test('the Details picker offers none, the core and the stations, and pinning draws a pinned pop-up', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const pick = await ui.find({ key: 'pin' })
  expect(pick).toBeDefined()
  expect(pick?.type).toBe('Select')
  const values = (pick?.props.options as { value: string }[]).map(o => o.value)
  expect(values).toEqual(expect.arrayContaining(['none', 'core', 's-files']))
  expect(JSON.stringify(await ui.find({ type: 'Svg' }))).not.toContain('pop pinned')

  await ui.select({ key: 'pin', value: 'core' })
  expect(JSON.stringify(await ui.find({ type: 'Svg' }))).toContain('pop pinned')
  await ui.unmount()
})

test('the header has Map and Details buttons that switch the view', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'view-simple' })).toBeDefined()
  expect(await ui.find({ key: 'view-detailed' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Agents' })).toBeUndefined()

  await ui.press({ key: 'view-detailed' })
  expect(await ui.find({ type: 'Text', text: 'Agents' })).toBeDefined()

  await ui.press({ key: 'view-simple' })
  expect(await ui.find({ type: 'Text', text: 'Agents' })).toBeUndefined()
  await ui.unmount()
})

test('the status line starts with Idle when nothing runs', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^Idle/ })).toBeDefined()
  await ui.unmount()
})

test('with no agents the Pin menu offers only none, the core and the stations', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const pick = await ui.find({ key: 'pin' })
  const values = (pick?.props.options as { value: string }[]).map(o => o.value)
  expect(values).toEqual([
    'none',
    'core',
    's-files',
    's-search',
    's-shell',
    's-web',
    's-mcp',
    's-agents',
    's-skills',
    's-memory',
    's-plan',
  ])
  await ui.unmount()
})

test('the command opens the Details view when given details', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'Agents' })).toBeUndefined()
  await $.command.run({
    command: 'swarm-map',
    args: 'details',
    origin: { kind: 'plugin', name: 'swarm-map' },
    presentation: { isFullscreen: true, columns: 120 },
  })
  expect(await ui.find({ type: 'Text', text: 'Agents' })).toBeDefined()
  await ui.unmount()
})
