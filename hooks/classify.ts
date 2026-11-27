import type { StationId } from '../types'

export const STATIONS: readonly { id: StationId; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'search', label: 'Search' },
  { id: 'shell', label: 'Shell' },
  { id: 'web', label: 'Web' },
  { id: 'mcp', label: 'MCP' },
  { id: 'agents', label: 'Agents' },
  { id: 'skills', label: 'Skills' },
  { id: 'memory', label: 'Memory' },
  { id: 'plan', label: 'Plan' },
]

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'LSP'])
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'ToolSearch'])
const WEB_TOOLS = new Set(['WebFetch', 'WebSearch'])
const AGENT_TOOLS = new Set(['Agent', 'Task', 'SendMessage', 'TaskStop', 'Workflow'])
const PLAN_TOOLS = new Set([
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'ExitPlanMode',
  'EnterPlanMode',
  'AskUserQuestion',
])
const NETWORK_COMMANDS = /^(curl|wget|gh|ssh|scp|rsync|npm|pnpm|yarn|pip|brew)\b|\bgit\s+(push|pull|fetch|clone)\b/

type Input = Record<string, unknown>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

/** The last two parts of a path: enough to recognise, never the whole path. */
export function shortPath(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts.slice(-2).join('/')
}

function host(url: string): string {
  const m = /^[a-z]+:\/\/([^/:?#]+)/i.exec(url)
  return m?.[1] ?? 'web'
}

const isMemoryPath = (p: string) => /\/\.claude\/(projects\/[^/]+\/)?memory\//.test(p) || /(^|\/)(CLAUDE|MEMORY)\.md$/.test(p)

export type Classified = {
  station: StationId
  label: string
  /** Set for a file tool: the short path and whether it writes. */
  file?: { label: string; isEdit: boolean }
}

/** Route a tool call to a station and give it a label that holds no content. */
export function classify(tool: string, input: Input): Classified {
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path)
  if (FILE_TOOLS.has(tool) && path) {
    const label = shortPath(path)
    const isEdit = EDIT_TOOLS.has(tool)
    return {
      station: isMemoryPath(path) ? 'memory' : 'files',
      label: `${tool} ${label}`,
      file: { label, isEdit },
    }
  }
  if (FILE_TOOLS.has(tool)) return { station: 'files', label: tool }
  if (SEARCH_TOOLS.has(tool)) return { station: 'search', label: tool }
  if (WEB_TOOLS.has(tool)) {
    const url = str(input.url)
    return { station: 'web', label: url ? `${tool} ${host(url)}` : tool }
  }
  if (tool === 'Bash') {
    const description = str(input.description)
    const command = str(input.command) ?? ''
    const first = /^\s*([\w./-]+)/.exec(command)?.[1]?.split('/').pop()
    const label = description ?? first ?? 'shell'
    return { station: NETWORK_COMMANDS.test(command.trim()) ? 'web' : 'shell', label: clip(label) }
  }
  if (AGENT_TOOLS.has(tool)) {
    const description = str(input.description)
    return { station: 'agents', label: description ? `${tool} ${clip(description)}` : tool }
  }
  if (tool === 'Skill') return { station: 'skills', label: `Skill ${str(input.skill) ?? ''}`.trim() }
  if (PLAN_TOOLS.has(tool) || tool.endsWith('__update_plan')) return { station: 'plan', label: tool.replace(/^mcp__.*__/, '') }
  if (tool.startsWith('mcp__')) {
    const [, server = 'mcp', name = ''] = tool.split('__')
    return { station: 'mcp', label: `${server} ${name}`.trim() }
  }
  return { station: 'shell', label: tool }
}

export function clip(text: string, max = 48): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** Short alias for a model id: `claude-opus-5-5` reads `opus 5.5`. */
export function modelShort(model: string | undefined): string {
  if (!model) return ''
  const m = /(opus|sonnet|haiku|fable)[-_ ]?(\d+)(?:[-_.](\d+))?/i.exec(model)
  if (!m) return model.replace(/^claude-/, '')
  return `${m[1]!.toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}
