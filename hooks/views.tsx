// The pane's two layouts. Both read one snapshot and draw with the surface's
// own elements; the map itself is one Svg.
import type { AgentNode, FileTouch, LogEvent, MapSession, Tally, UiState } from '../types'
import { STATIONS, modelShort } from './classify'
import { agentKey, drawMap, nodeDetails, shownAgents } from './draw-map'
import type { PopLine } from './draw-map'
import { burnRisk, fmtMs, fmtTokens, fmtUsd, foldLog, isLive, pct } from './model'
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
  select: (key: string) => void
  openAgent: (agentId: string) => void
}

// The elements as the desktop table gives them. Typed loosely here so one
// module serves the pane hook; the hook passes the resolved table in.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = (props: any, ...children: any[]) => any
export type Elements = { Box: El; Text: El; Button: El; Svg: El; Progress: El; Select: El }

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
  const tone = burnRisk({ status: 'running', samples, window, tokenCount: samples[samples.length - 1]! }) ? DARK.red : DARK.accent
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<polyline points="${pts}" fill="none" stroke="${tone}" stroke-width="1.4" stroke-linejoin="round"/></svg>`
  )
}

function tagOf(agents: readonly AgentNode[], loop: string): string {
  if (loop === 'main') return ''
  return agents.find(a => a.id === loop)?.tag ?? 'agent'
}

/**
 * The Map view's node buttons: Claude, the stations used this session, then
 * the agents on the map (running first), plus the selected agent if it has
 * left the map but is still known.
 */
export function nodeOptions(s: Snapshot): { value: string; label: string }[] {
  const onMap = new Set(shownAgents(s.agents, s.now).map(x => x.node.id))
  const agents = [...s.agents]
    .filter(a => onMap.has(a.id) || agentKey(a.id) === s.ui.selected)
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || a.startTime - b.startTime)
    .slice(0, 8)
  return [
    { value: 'core', label: 'Claude' },
    ...STATIONS.filter(st => (s.tally[st.id]?.count ?? 0) > 0 || `s-${st.id}` === s.ui.selected).map(st => ({
      value: `s-${st.id}`,
      label: st.label,
    })),
    ...agents.map(a => ({ value: agentKey(a.id), label: `${isLive(a) ? '● ' : ''}${a.tag}` })),
  ]
}

/** The selection, or Claude when it names nothing the session still knows. */
export function selectedKey(s: Snapshot): string {
  return nodeDetails(s.ui.selected, s) ? s.ui.selected : 'core'
}

/** The live state first: what is running, then context and spend. The disc already names the model. */
function statusLine(s: Snapshot): string {
  const live = s.agents.filter(isLive).length
  const running = s.events.some(e => e.status === 'running')
  const state = live > 0 ? `${live} agent${live === 1 ? '' : 's'} running` : running ? 'Working' : 'Idle'
  return `${state} · context ${s.session.contextPct}% · ${fmtUsd(s.session.usd)} est.`
}

/**
 * One row that wraps rather than overlaps: the status takes what room is
 * left, and the controls move to their own line when the pane is narrow.
 * The view switch is a pair of real buttons, the current view marked primary.
 */
function Header(el: Elements, s: Snapshot, act: Actions) {
  const { Box, Text, Button } = el
  const detailed = s.ui.view === 'detailed'
  return (
    <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap={2} rowGap={1}>
      <Box flexGrow={1} flexShrink={1} minWidth={24}>
        <Text mono tabular dimColor wrap="truncate-end">
          {statusLine(s)}
        </Text>
      </Box>
      <Box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
        <Button key="view-simple" variant={detailed ? 'secondary' : 'primary'} onPress={() => act.setView('simple')}>
          Map
        </Button>
        <Button key="view-detailed" variant={detailed ? 'primary' : 'secondary'} onPress={() => act.setView('detailed')}>
          Details
        </Button>
      </Box>
    </Box>
  )
}

/**
 * The pane's size in CSS pixels, from its size in cells of the code font.
 * The desktop app reports about 9 px a column and 19 px a line (measured).
 */
export type PaneSize = { width: number; height: number; isWidget: boolean }
const CELL_W = 9
const CELL_H = 19

export function paneSize(columns: number | undefined, rows: number | undefined, isWidget: boolean): PaneSize {
  const width = Math.max(240, Math.round((columns ?? 60) * CELL_W))
  const height = rows ? Math.round(rows * CELL_H) : Math.round(width * 1.2)
  return { width, height, isWidget }
}

/**
 * The map at `width` by `height` CSS pixels. Its own units are pixels over a
 * zoom, so a bigger pane draws a somewhat bigger map rather than a sparser one.
 */
function MapBox(el: Elements, s: Snapshot, width: number, height: number, isGlance = false) {
  const { Svg } = el
  const zoom = Math.max(0.8, Math.min(1.45, Math.min(width, height) / 460))
  const source = drawMap({
    now: s.now,
    width: width / zoom,
    height: height / zoom,
    session: s.session,
    tally: s.tally,
    events: s.events,
    agents: s.agents,
    files: s.files,
    isDetailed: s.ui.view === 'detailed',
    isGlance,
    selected: selectedKey(s),
  })
  const live = s.agents.filter(isLive)
  const alt =
    `Session map: context ${s.session.contextPct}%, ` +
    `${live.length} active agents${live.length ? `: ${live.map(a => a.description).join(', ')}` : ''}. ` +
    (s.ui.view === 'detailed' ? 'Hover a node for details.' : 'Pick a node below the map for its details.')
  return isGlance ? (
    <Svg source={source} alt={alt} isInteractive width={120} height={120} />
  ) : (
    <Svg source={source} alt={alt} isInteractive width={Math.round(width)} height={Math.round(height)} />
  )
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
        const toFull = burnRisk(a)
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
            {a.label !== '' && a.label !== a.description && (
              <Text dimColor wrap="truncate-end">
                {a.label}
              </Text>
            )}
            {toFull !== undefined && (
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

/** Host theme colours for a details line, so the box reads in light and dark. */
function lineProps(l: PopLine): { color?: string; dimColor?: boolean; weight?: 'semibold' } {
  if (l.bold) return { weight: 'semibold' }
  switch (l.tone) {
    case 'red':
      return { color: 'error' }
    case 'accent':
    case 'hot':
      return { color: 'warning' }
    case 'teal':
      return { color: 'success' }
    case 'dim':
      return { dimColor: true }
    default:
      return {}
  }
}

/** The most lines the details box shows; the map's height allows for this many. */
const DETAIL_LINES = 12

/**
 * The Map view's node buttons and, below them, the selected node's details:
 * the same lines its pop-up would show, drawn as pane text so a redraw of the
 * map never closes them.
 */
function NodeDetails(el: Elements, s: Snapshot, act: Actions) {
  const { Box, Text, Button } = el
  const key = selectedKey(s)
  const lines = (nodeDetails(key, s) ?? []).slice(0, DETAIL_LINES)
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        {nodeOptions(s).map(o => (
          <Button
            key={`node-${o.value}`}
            variant={o.value === key ? 'primary' : 'secondary'}
            onPress={() => act.select(o.value)}
          >
            {o.label}
          </Button>
        ))}
      </Box>
      <Box key="details" flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
        {lines.map((l, i) => (
          <Text key={`d-${i}`} mono tabular wrap="truncate-end" {...lineProps(l)}>
            {l.text}
          </Text>
        ))}
      </Box>
    </Box>
  )
}

/** The header takes about this much of the pane, with its gap. */
const HEADER_PX = 34
/** The node buttons and the details box below the Map view's map. */
const DETAILS_PX = (DETAIL_LINES + 5) * CELL_H

/**
 * The map, then the node buttons and the selected node's details. There are
 * no pop-ups here, so nothing closes when the map redraws.
 */
export function SimpleView(el: Elements, s: Snapshot, act: Actions, size: PaneSize) {
  const { Box } = el
  if (size.isWidget) return MapBox(el, s, 120, 120, true)
  // No taller than about its width: a tall pane gets a compact map and the
  // details below it, not a stretched ring of mostly idle stations.
  const mapH = Math.max(260, Math.min(size.height - HEADER_PX - DETAILS_PX, size.width * 1.05))
  return (
    <Box flexDirection="column" gap={1}>
      {Header(el, s, act)}
      {MapBox(el, s, size.width, mapH)}
      {NodeDetails(el, s, act)}
    </Box>
  )
}

export function DetailedView(el: Elements, s: Snapshot, act: Actions, size: PaneSize) {
  const { Box, Text } = el
  if (size.isWidget) return MapBox(el, s, 120, 120, true)
  const mapH = Math.max(300, Math.min(size.width * 0.9, (size.height - HEADER_PX) * 0.65))
  return (
    <Box flexDirection="column" gap={1}>
      {Header(el, s, act)}
      {MapBox(el, s, size.width, mapH)}
      {StationSummary(el, s)}
      <Text weight="semibold">Agents</Text>
      {AgentRows(el, s, act, true)}
      {SessionPanel(el, s)}
      {FilesPanel(el, s)}
      <Text weight="semibold">Log</Text>
      {Log(el, s, act, Math.max(16, Math.round(size.height / 19) - 20), true)}
    </Box>
  )
}
