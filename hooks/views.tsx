// The pane's two layouts. Both read one snapshot and draw with the surface's
// own elements; the map itself is one Svg.
import type { AgentNode, FileTouch, LogEvent, MapSession, Tally, UiState } from '../types'
import { STATIONS, modelShort } from './classify'
import { drawMap, mapHeight, W } from './draw-map'
import { fmtMs, fmtTokens, fmtUsd, foldLog, isLive, pct, secondsToFull } from './model'
import { DARK } from './palette'

export type Snapshot = {
  now: number
  session: MapSession
  tally: Tally
  events: readonly LogEvent[]
  agents: readonly AgentNode[]
  files: readonly FileTouch[]
  ui: UiState
}

export type Actions = {
  setView: (view: UiState['view']) => void
  setFilter: (filter: string) => void
  openAgent: (agentId: string) => void
}

// The elements as the desktop table gives them. Typed loosely here so one
// module serves the pane hook; the hook passes the resolved table in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = (props: any, ...children: any[]) => any
export type Elements = { Box: El; Text: El; Button: El; Svg: El; Progress: El }

const MARK: Record<string, string> = { running: '●', done: '·', error: '✕' }

function marker(e: LogEvent): string {
  if (e.kind === 'model') return '◆'
  if (e.kind === 'turn') return '▸'
  if (e.kind === 'compact') return '◇'
  if (e.kind === 'warn') return '!'
  if (e.kind === 'spawn') return '+'
  return MARK[e.status] ?? '·'
}

function sparkline(samples: readonly number[], window: number): string {
  const w = 64
  const h = 16
  if (samples.length < 2) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"></svg>`
  }
  const max = Math.max(window * 0.05, ...samples)
  const pts = samples
    .map((v, i) => `${((i / (samples.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 1 - (v / max) * (h - 2)).toFixed(1)}`)
    .join(' ')
  const tone = secondsToFull(samples, window) !== undefined && secondsToFull(samples, window)! < 120 ? DARK.red : DARK.accent
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<polyline points="${pts}" fill="none" stroke="${tone}" stroke-width="1.4" stroke-linejoin="round"/></svg>`
  )
}

function tagOf(agents: readonly AgentNode[], loop: string): string {
  if (loop === 'main') return ''
  return agents.find(a => a.id === loop)?.tag ?? 'agent'
}

function Header(el: Elements, s: Snapshot, act: Actions) {
  const { Box, Text, Button } = el
  const live = s.agents.filter(isLive).length
  const detailed = s.ui.view === 'detailed'
  return (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
      <Text mono tabular dimColor>
        {modelShort(s.session.model) || 'model'} · ctx {s.session.contextPct}% · {fmtUsd(s.session.usd)} est. · {live}{' '}
        agent{live === 1 ? '' : 's'} active
      </Text>
      <Button key="view" plain onPress={() => act.setView(detailed ? 'simple' : 'detailed')}>
        {detailed ? 'Simple view' : 'Detailed view'}
      </Button>
    </Box>
  )
}

function MapBox(el: Elements, s: Snapshot, width: number) {
  const { Svg } = el
  const source = drawMap({
    now: s.now,
    session: s.session,
    tally: s.tally,
    events: s.events,
    agents: s.agents,
    isDetailed: s.ui.view === 'detailed',
  })
  const drawn = Math.min(W, width)
  const live = s.agents.filter(isLive)
  const alt =
    `Session map: context ${s.session.contextPct}%, ` +
    `${live.length} active agents${live.length ? `: ${live.map(a => a.description).join(', ')}` : ''}.`
  return <Svg source={source} alt={alt} isInteractive width={drawn} height={Math.round((drawn * mapHeight(s.agents.length)) / W)} />
}

function AgentRows(el: Elements, s: Snapshot, act: Actions, isDetailed: boolean) {
  const { Box, Text, Button, Progress, Svg } = el
  if (s.agents.length === 0) return <Text dimColor>No subagents yet.</Text>
  const list = [...s.agents].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.startTime - a.startTime)
  return (
    <Box flexDirection="column" gap={isDetailed ? 1 : 0}>
      {list.map(a => {
        const live = isLive(a)
        const elapsed = (a.endTime ?? s.now) - a.startTime
        const fill = pct(a.tokenCount, a.window)
        const dot = a.status === 'failed' || a.status === 'stopped' ? '✕' : live ? '●' : '✓'
        const tone = a.status === 'failed' || a.status === 'stopped' ? DARK.red : live ? DARK.accent : DARK.teal
        const toFull = live ? secondsToFull(a.samples, a.window) : undefined
        return (
          <Box key={`agent-${a.id}`} flexDirection="column">
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={tone}>{dot}</Text>
              <Button key={`open-${a.id}`} plain onPress={() => act.openAgent(a.id)}>
                {a.description || a.type}
              </Button>
              <Text dimColor mono>
                {a.tag}
              </Text>
              <Box flexGrow={1} />
              <Text mono tabular dimColor>
                {fmtTokens(a.tokenCount)}/{fmtTokens(a.window)} · {fmtUsd(a.usd)} · {fmtMs(elapsed)}
              </Text>
            </Box>
            <Progress
              label={`${a.tag} context`}
              value={fill}
              max={100}
              valueText={`${fill}%`}
              color={fill >= 90 ? DARK.red : fill >= 70 ? DARK.accent : DARK.ash}
            />
            {a.label !== '' && (
              <Text dimColor wrap="truncate-end">
                {a.label}
              </Text>
            )}
            {toFull !== undefined && toFull < 120 && (
              <Text color={DARK.red}>Filling fast: about {Math.round(toFull)} s to a full window</Text>
            )}
            {isDetailed && (
              <Box flexDirection="row" gap={2} alignItems="center">
                <Svg source={sparkline(a.samples, a.window)} alt={`${a.tag} token trend`} width={64} height={16} />
                <Text mono tabular dimColor>
                  {a.type}
                  {a.model ? ` · ${modelShort(a.model)}` : ''}
                  {a.effort ? ` · ${a.effort}` : ''} · in {fmtTokens(a.input)} · out {fmtTokens(a.output)} · cache r{' '}
                  {fmtTokens(a.cacheRead)} w {fmtTokens(a.cacheWrite)} · {a.tools} tools
                </Text>
                <Button key={`filter-${a.id}`} plain onPress={() => act.setFilter(s.ui.filter === a.id ? 'all' : a.id)}>
                  {s.ui.filter === a.id ? 'Show all' : 'Log'}
                </Button>
              </Box>
            )}
          </Box>
        )
      })}
    </Box>
  )
}

function Log(el: Elements, s: Snapshot, act: Actions, rows: number, isDetailed: boolean) {
  const { Box, Text, Button } = el
  const all = foldLog(s.events, s.ui.filter)
  const running = all.filter(r => r.event.status === 'running')
  const rest = all.filter(r => r.event.status !== 'running')
  const shown = [...rest.slice(-Math.max(0, rows - running.length)), ...running]
  const filters = ['all', 'main', 'errors']
  return (
    <Box flexDirection="column">
      {isDetailed && (
        <Box flexDirection="row" gap={1}>
          {filters.map(f => (
            <Button key={`f-${f}`} plain dimColor={s.ui.filter !== f} onPress={() => act.setFilter(f)}>
              {f === 'all' ? 'All' : f === 'main' ? 'Main' : 'Errors'}
            </Button>
          ))}
          {!filters.includes(s.ui.filter) && <Text color={DARK.accent}>[{tagOf(s.agents, s.ui.filter)}]</Text>}
        </Box>
      )}
      {shown.length === 0 && <Text dimColor>Nothing yet.</Text>}
      {shown.map(({ event: e, folded }) => {
        const tag = tagOf(s.agents, e.loop)
        const tone =
          e.status === 'error' || e.kind === 'warn'
            ? DARK.red
            : e.status === 'running'
              ? DARK.accent
              : e.kind === 'model'
                ? DARK.hot
                : undefined
        const right = [
          e.kind === 'tool' && e.status === 'running' ? '' : e.ms !== undefined ? fmtMs(e.ms) : '-',
          e.tokens ? `+${fmtTokens(e.tokens)}` : '',
          e.usd ? `+${fmtUsd(e.usd)}` : '',
        ]
          .filter(Boolean)
          .join(' ')
        return (
          <Box key={`ev-${e.id}`} flexDirection="row" gap={1}>
            <Text color={tone}>{marker(e)}</Text>
            {tag !== '' && (
              <Text mono dimColor>
                [{tag}]
              </Text>
            )}
            <Text wrap="truncate-end" color={tone} dimColor={e.status === 'done' && e.kind === 'tool'}>
              {e.label}
              {folded > 0 ? ` +${folded}` : ''}
            </Text>
            <Box flexGrow={1} />
            <Text mono tabular dimColor>
              {right}
            </Text>
          </Box>
        )
      })}
    </Box>
  )
}

function SessionPanel(el: Elements, s: Snapshot) {
  const { Box, Text, Progress } = el
  const ss = s.session
  const max = ss.breakdownMax || ss.window
  return (
    <Box flexDirection="column" gap={0}>
      <Text weight="semibold">Session</Text>
      <Text mono tabular dimColor>
        {modelShort(ss.model)} · {fmtTokens(ss.contextTokens)} of {fmtTokens(ss.window)} tokens · {fmtUsd(ss.usd)}{' '}
        estimated{ss.hasUnknownPrice ? ' (a model has no known price)' : ''}
      </Text>
      {ss.breakdown.map(b => (
        <Progress
          key={`ctx-${b.name}`}
          label={b.name}
          value={b.tokens}
          max={max}
          valueText={`${fmtTokens(b.tokens)} (${pct(b.tokens, max)}%)`}
          color={b.name.toLowerCase().includes('free') ? DARK.line : DARK.ash}
        />
      ))}
      {ss.rateLimits.map(r => (
        <Progress
          key={`rl-${r.kind}`}
          label={`Rate limit, ${r.kind.replace(/_/g, ' ')}`}
          value={r.percentUsed}
          max={100}
          valueText={`${Math.round(r.percentUsed)}%${r.resetsAt ? `, resets ${r.resetsAt.slice(11, 16)}` : ''}`}
          color={r.percentUsed >= 90 ? DARK.red : r.percentUsed >= 70 ? DARK.accent : DARK.teal}
        />
      ))}
    </Box>
  )
}

function FilesPanel(el: Elements, s: Snapshot) {
  const { Box, Text } = el
  return (
    <Box flexDirection="column">
      <Text weight="semibold">Files touched</Text>
      {s.files.length === 0 && <Text dimColor>None yet.</Text>}
      {s.files.slice(0, 12).map(f => (
        <Box key={`file-${f.label}`} flexDirection="row" gap={1}>
          <Text mono wrap="truncate-start">
            {f.label}
          </Text>
          <Box flexGrow={1} />
          <Text mono tabular dimColor>
            {f.reads} read{f.reads === 1 ? '' : 's'}
            {f.edits ? ` · ${f.edits} edit${f.edits === 1 ? '' : 's'}` : ''}
          </Text>
        </Box>
      ))}
    </Box>
  )
}

function StationSummary(el: Elements, s: Snapshot) {
  const { Text } = el
  const parts = STATIONS.filter(st => (s.tally[st.id]?.count ?? 0) > 0).map(
    st => `${st.label} ${s.tally[st.id]!.count}${s.tally[st.id]!.errors ? ` (${s.tally[st.id]!.errors} failed)` : ''}`,
  )
  return parts.length ? (
    <Text mono dimColor>
      {parts.join(' · ')}
    </Text>
  ) : null
}

export function SimpleView(el: Elements, s: Snapshot, act: Actions, cols: number, rows: number) {
  const { Box, Text } = el
  return (
    <Box flexDirection="column" gap={1}>
      {Header(el, s, act)}
      {MapBox(el, s, Math.min(380, cols * 8))}
      <Text weight="semibold">Agents</Text>
      {AgentRows(el, s, act, false)}
      <Text weight="semibold">Log</Text>
      {Log(el, s, act, Math.max(6, Math.min(12, rows - 30)), false)}
    </Box>
  )
}

export function DetailedView(el: Elements, s: Snapshot, act: Actions, cols: number, rows: number) {
  const { Box, Text } = el
  return (
    <Box flexDirection="column" gap={1}>
      {Header(el, s, act)}
      {MapBox(el, s, cols * 8)}
      {StationSummary(el, s)}
      <Text weight="semibold">Agents</Text>
      {AgentRows(el, s, act, true)}
      {SessionPanel(el, s)}
      {FilesPanel(el, s)}
      <Text weight="semibold">Log</Text>
      {Log(el, s, act, Math.max(16, rows - 20), true)}
    </Box>
  )
}
