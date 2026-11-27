import { expect, test } from 'claude-code/testing'

import type { AgentNode, FileTouch, LogEvent } from '../types'
import { classify, modelShort } from './classify'
import {
  AGENT_LINGER,
  MAX_EVENTS,
  MAX_FILES,
  bumpTally,
  burnRisk,
  capAgents,
  fmtMs,
  fmtTokens,
  fmtUsd,
  foldLog,
  mergeAgents,
  newAgent,
  patchEvent,
  pct,
  pruneAgents,
  pushEvent,
  secondsToFull,
  tagFor,
  touchFile,
} from './model'
import type { AgentReading } from './model'

const ev = (id: string, over: Partial<LogEvent> = {}): LogEvent => ({
  id,
  t: 0,
  loop: 'main',
  kind: 'tool',
  station: 'files',
  label: id,
  status: 'done',
  ...over,
})

const reading = (id: string, over: Partial<AgentReading> = {}): AgentReading => ({
  id,
  description: 'desc',
  type: 'Explore',
  status: 'running',
  label: 'lbl',
  startTime: 1000,
  tokenCount: 10,
  tokenSamples: [],
  ...over,
})

// pushEvent

test('pushEvent keeps lists under the cap untouched', () => {
  expect(pushEvent([ev('a')], ev('b')).map(e => e.id)).toEqual(['a', 'b'])
})

test('pushEvent caps at MAX_EVENTS and drops the oldest finished event first', () => {
  const list = Array.from({ length: MAX_EVENTS }, (_, i) => ev(`e${i}`))
  const next = pushEvent(list, ev('new'))
  expect(next).toHaveLength(MAX_EVENTS)
  expect(next[0]!.id).toBe('e1')
  expect(next[next.length - 1]!.id).toBe('new')
})

test('pushEvent never drops a running event while a finished one exists', () => {
  const list = Array.from({ length: MAX_EVENTS }, (_, i) =>
    ev(`e${i}`, { status: i === 150 ? 'done' : 'running' }),
  )
  const next = pushEvent(list, ev('new', { status: 'running' }))
  expect(next).toHaveLength(MAX_EVENTS)
  expect(next.some(e => e.id === 'e150')).toBe(false)
  expect(next.some(e => e.id === 'e0')).toBe(true)
  expect(next.filter(e => e.status === 'running')).toHaveLength(MAX_EVENTS)
})

// patchEvent

test('patchEvent patches only the matching id', () => {
  const list = [ev('a', { status: 'running' }), ev('b', { status: 'running' })]
  const next = patchEvent(list, 'b', { status: 'done', ms: 40 })
  expect(next[0]).toEqual(list[0])
  expect(next[1]).toMatchObject({ id: 'b', status: 'done', ms: 40 })
  expect(list[1]!.status).toBe('running')
})

// bumpTally

test('bumpTally start increments count and running', () => {
  const t = bumpTally({}, 'shell', { start: true }, 5)
  expect(t.shell).toEqual({ count: 1, errors: 0, running: 1, lastAt: 5, errorAt: 0 })
})

test('bumpTally end decrements running but never below zero', () => {
  let t = bumpTally({}, 'shell', { start: true }, 1)
  t = bumpTally(t, 'shell', { end: true }, 2)
  expect(t.shell!.running).toBe(0)
  t = bumpTally(t, 'shell', { end: true }, 3)
  expect(t.shell!.running).toBe(0)
  expect(t.shell!.count).toBe(1)
})

test('bumpTally error sets errorAt and errors, and leaves other stations alone', () => {
  const base = bumpTally({}, 'web', { start: true }, 1)
  const t = bumpTally(base, 'shell', { end: true, error: true }, 9)
  expect(t.shell).toMatchObject({ errors: 1, errorAt: 9, running: 0 })
  expect(t.web).toEqual(base.web)
  const later = bumpTally(t, 'shell', { start: true }, 12)
  expect(later.shell!.errorAt).toBe(9)
})

// touchFile

test('touchFile merges reads and edits for the same label', () => {
  let list: FileTouch[] = []
  list = touchFile(list, 'a/b.ts', false, 1)
  list = touchFile(list, 'a/b.ts', false, 2)
  list = touchFile(list, 'a/b.ts', true, 3)
  expect(list).toEqual([{ label: 'a/b.ts', reads: 2, edits: 1, lastAt: 3 }])
})

test('touchFile ranks edits above reads', () => {
  let list: FileTouch[] = []
  list = touchFile(list, 'read.ts', false, 1)
  list = touchFile(list, 'read.ts', false, 2)
  list = touchFile(list, 'edit.ts', true, 3)
  expect(list.map(f => f.label)).toEqual(['edit.ts', 'read.ts'])
  list = touchFile(list, 'other.ts', false, 4)
  expect(list[0]!.label).toBe('edit.ts')
})

test('touchFile keeps at most MAX_FILES', () => {
  let list: FileTouch[] = []
  for (let i = 0; i < MAX_FILES + 5; i++) list = touchFile(list, `f${i}.ts`, false, i)
  expect(list).toHaveLength(MAX_FILES)
  expect(list.some(f => f.label === `f${MAX_FILES + 4}.ts`)).toBe(true)
  expect(list.some(f => f.label === 'f0.ts')).toBe(false)
})

// mergeAgents and newAgent

test('mergeAgents creates a node tagged by nextTag from a new reading', () => {
  const tags: string[] = []
  const nodes = mergeAgents([], [reading('a1', { type: 'Explore' })], 5000, type => {
    tags.push(type)
    return 'explore-1'
  })
  expect(tags).toEqual(['Explore'])
  expect(nodes).toHaveLength(1)
  expect(nodes[0]).toMatchObject({ id: 'a1', tag: 'explore-1', status: 'running', startTime: 1000, tokenCount: 10 })
})

test('mergeAgents keeps tag, tools and tally of an existing node and does not call nextTag', () => {
  const tally = { files: { count: 2, errors: 0, running: 0, lastAt: 1, errorAt: 0 } }
  const was = newAgent('a1', 'keep-1', { tools: 7, tally }, 1000)
  const nodes = mergeAgents([was], [reading('a1', { tokenCount: 99 })], 6000, () => {
    throw new Error('nextTag must not be called')
  })
  expect(nodes[0]).toMatchObject({ tag: 'keep-1', tools: 7, tally, tokenCount: 99 })
})

test('mergeAgents maps killed to stopped and unknown statuses to running', () => {
  const nodes = mergeAgents([], [reading('a', { status: 'killed' }), reading('b', { status: 'weird' })], 5000, () => 't')
  expect(nodes.find(n => n.id === 'a')!.status).toBe('stopped')
  expect(nodes.find(n => n.id === 'b')!.status).toBe('running')
})

test('mergeAgents sets endTime when the agent leaves live and keeps it stable', () => {
  const tag = () => 't'
  let nodes = mergeAgents([], [reading('a')], 2000, tag)
  expect(nodes[0]!.endTime).toBeUndefined()
  nodes = mergeAgents(nodes, [reading('a', { status: 'completed' })], 3000, tag)
  expect(nodes[0]!.endTime).toBe(3000)
  nodes = mergeAgents(nodes, [reading('a', { status: 'completed' })], 9000, tag)
  expect(nodes[0]!.endTime).toBe(3000)
})

test('mergeAgents sums usage arrays into the token fields', () => {
  const usage = [
    { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 },
    { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
  ]
  const nodes = mergeAgents([], [reading('a', { usage })], 5000, () => 't')
  expect(nodes[0]).toMatchObject({ input: 11, output: 22, cacheRead: 33, cacheWrite: 44 })
})

// pruneAgents

test('pruneAgents drops old finished agents, keeps live and recent ones', () => {
  const now = 1_000_000
  const nodes: AgentNode[] = [
    newAgent('live', 't1', { status: 'running' }, 0),
    newAgent('old', 't2', { status: 'completed', endTime: now - AGENT_LINGER - 1 }, 0),
    newAgent('recent', 't3', { status: 'failed', endTime: now - 1000 }, 0),
  ]
  expect(pruneAgents(nodes, now).map(n => n.id)).toEqual(['live', 'recent'])
})

test('pruneAgents keeps the parent of a kept child', () => {
  const now = 1_000_000
  const nodes: AgentNode[] = [
    newAgent('parent', 'p', { status: 'completed', endTime: now - AGENT_LINGER - 1 }, 0),
    newAgent('child', 'c', { status: 'running', parentId: 'parent' }, 0),
    newAgent('orphan', 'o', { status: 'completed', endTime: now - AGENT_LINGER - 1 }, 0),
  ]
  expect(pruneAgents(nodes, now).map(n => n.id)).toEqual(['parent', 'child'])
})

// secondsToFull

test('secondsToFull is undefined with fewer than two samples or no growth', () => {
  expect(secondsToFull([], 10_000)).toBeUndefined()
  expect(secondsToFull([500], 10_000)).toBeUndefined()
  expect(secondsToFull([500, 500, 500], 10_000)).toBeUndefined()
  expect(secondsToFull([900, 500], 10_000)).toBeUndefined()
})

test('secondsToFull extrapolates the recent burn rate', () => {
  // 3000 tokens over 3 periods of 5 s is 200 tokens/s; 6000 left gives 30 s.
  expect(secondsToFull([1000, 2000, 3000, 4000], 10_000, 5000)).toBe(30)
  // Only the last four samples count: the early jump is ignored.
  expect(secondsToFull([0, 1000, 2000, 3000, 4000], 10_000)).toBe(30)
  // Already full clamps at zero.
  expect(secondsToFull([1000, 2000], 1500)).toBe(0)
})

// foldLog

test('foldLog filters by all, main, errors and agent id', () => {
  const list = [
    ev('m1', { loop: 'main', station: 'files' }),
    ev('a1', { loop: 'ag1', station: 'shell' }),
    ev('m2', { loop: 'main', status: 'error', station: 'web' }),
    ev('w1', { loop: 'ag1', kind: 'warn', status: 'done', station: undefined }),
  ]
  expect(foldLog(list, 'all').map(r => r.event.id)).toEqual(['m1', 'a1', 'm2', 'w1'])
  expect(foldLog(list, 'main').map(r => r.event.id)).toEqual(['m1', 'm2'])
  expect(foldLog(list, 'errors').map(r => r.event.id)).toEqual(['m2', 'w1'])
  expect(foldLog(list, 'ag1').map(r => r.event.id)).toEqual(['a1', 'w1'])
})

test('foldLog folds consecutive done calls at the same station and loop', () => {
  const rows = foldLog([ev('1'), ev('2'), ev('3'), ev('4', { station: 'shell' }), ev('5', { loop: 'x' })], 'all')
  expect(rows.map(r => [r.event.id, r.folded])).toEqual([
    ['3', 2],
    ['4', 0],
    ['5', 0],
  ])
})

test('foldLog does not fold running or error rows', () => {
  const running = foldLog([ev('1', { status: 'running' }), ev('2', { status: 'running' })], 'all')
  expect(running).toHaveLength(2)
  const errors = foldLog([ev('1', { status: 'error' }), ev('2', { status: 'error' })], 'all')
  expect(errors).toHaveLength(2)
  const mixed = foldLog([ev('1'), ev('2', { status: 'error' }), ev('3')], 'all')
  expect(mixed.map(r => r.folded)).toEqual([0, 0, 0])
})

// formatters

test('fmtTokens boundaries', () => {
  expect(fmtTokens(undefined)).toBe('-')
  expect(fmtTokens(999)).toBe('999')
  expect(fmtTokens(1000)).toBe('1.0k')
  expect(fmtTokens(9999)).toBe('10k')
  expect(fmtTokens(10_000)).toBe('10k')
  expect(fmtTokens(1_200_000)).toBe('1.2M')
})

test('fmtUsd boundaries', () => {
  expect(fmtUsd(undefined)).toBe('-')
  expect(fmtUsd(0)).toBe('$0')
  expect(fmtUsd(0.004)).toBe('<$0.01')
  expect(fmtUsd(0.5)).toBe('$0.50')
  expect(fmtUsd(12.3)).toBe('$12.3')
})

test('fmtMs boundaries', () => {
  expect(fmtMs(undefined)).toBe('-')
  expect(fmtMs(500)).toBe('500 ms')
  expect(fmtMs(1500)).toBe('1.5 s')
  expect(fmtMs(12_000)).toBe('12 s')
  expect(fmtMs(75_000)).toBe('1m 15s')
})

test('pct rounds, caps at 100 and guards a zero whole', () => {
  expect(pct(1, 0)).toBe(0)
  expect(pct(0, 100)).toBe(0)
  expect(pct(1, 3)).toBe(33)
  expect(pct(150, 100)).toBe(100)
})

// classify

test('classify routes a Read to files with a two-part label, never the full path', () => {
  const c = classify('Read', { file_path: '/a/b/c/d.ts' })
  expect(c.station).toBe('files')
  expect(c.label).toBe('Read c/d.ts')
  expect(c.label).not.toContain('/a/b')
  expect(c.file).toEqual({ label: 'c/d.ts', isEdit: false })
  expect(classify('Edit', { file_path: '/a/b/c/d.ts' }).file?.isEdit).toBe(true)
})

test('classify sends memory paths to memory', () => {
  expect(classify('Read', { file_path: '/home/u/.claude/projects/x/memory/note.md' }).station).toBe('memory')
})

test('classify Bash uses the description and never leaks the command', () => {
  const c = classify('Bash', { description: 'List files', command: 'ls -la /secret/place' })
  expect(c.station).toBe('shell')
  expect(c.label).toBe('List files')
  expect(c.label).not.toContain('secret')
  expect(classify('Bash', { command: 'ls -la' }).label).toBe('ls')
})

test('classify routes network shell commands to web', () => {
  expect(classify('Bash', { command: 'curl -s https://example.com' }).station).toBe('web')
})

test('classify WebFetch labels the host only', () => {
  const c = classify('WebFetch', { url: 'https://example.com/path/secret?q=1' })
  expect(c.station).toBe('web')
  expect(c.label).toBe('WebFetch example.com')
})

test('classify routes mcp tools to mcp', () => {
  const c = classify('mcp__srv__tool', {})
  expect(c.station).toBe('mcp')
  expect(c.label).toBe('srv tool')
})

test('classify Grep goes to search and omits the pattern', () => {
  const c = classify('Grep', { pattern: 'hunter2', path: '/x/y' })
  expect(c.station).toBe('search')
  expect(c.label).not.toContain('hunter2')
})

test('modelShort aliases model ids', () => {
  expect(modelShort('claude-opus-5-5')).toBe('opus 5.5')
  expect(modelShort(undefined)).toBe('')
})

// tagFor, default numbering, capAgents, burnRisk

test('tagFor shortens the type and numbers it', () => {
  expect(tagFor('general-purpose', 3)).toBe('general-pu-3')
  expect(tagFor('', 1)).toBe('agent-1')
})

test('mergeAgents numbers new agents by position and never retags existing ones', () => {
  let nodes = mergeAgents([], [reading('a'), reading('b')], 5000)
  expect(nodes.map(n => n.tag.slice(-2))).toEqual(['-1', '-2'])
  const before = nodes.map(n => n.tag)
  nodes = mergeAgents(nodes, [reading('c'), reading('a', { tokenCount: 50 })], 6000)
  expect(nodes.find(n => n.id === 'c')!.tag.endsWith('-3')).toBe(true)
  expect(nodes.filter(n => n.id !== 'c').map(n => n.tag)).toEqual(before)
  nodes = mergeAgents(nodes, [reading('b', { status: 'completed' })], 7000)
  expect(nodes.filter(n => n.id !== 'c').map(n => n.tag)).toEqual(before)
})

test('capAgents drops the oldest finished and keeps every live agent', () => {
  const nodes: AgentNode[] = Array.from({ length: 65 }, (_, i) =>
    i < 10
      ? newAgent(`live${i}`, `t-${i}`, { status: 'running' }, 0)
      : newAgent(`done${i}`, `t-${i}`, { status: 'completed', endTime: 1000 - i }, 0),
  )
  const kept = capAgents(nodes)
  expect(kept).toHaveLength(60)
  expect(kept.filter(n => n.id.startsWith('live'))).toHaveLength(10)
  const dropped = nodes.filter(n => !kept.includes(n)).map(n => n.id)
  // The smallest endTime values belong to the highest indices.
  expect(dropped.sort()).toEqual(['done60', 'done61', 'done62', 'done63', 'done64'])
})

test('burnRisk is undefined unless a live, half-full agent is growing fast', () => {
  const grow = [130_000, 140_000, 150_000, 160_000]
  const live = { status: 'running' as const, samples: grow, window: 200_000, tokenCount: 160_000 }
  expect(burnRisk({ ...live, status: 'completed' })).toBeUndefined()
  expect(burnRisk({ ...live, samples: grow.slice(0, 2) })).toBeUndefined()
  expect(burnRisk({ ...live, tokenCount: 90_000 })).toBeUndefined()
  const left = burnRisk(live)
  expect(left).toBeDefined()
  expect(left!).toBeLessThan(120)
})
