export type Usage = {
  agent: string
  model: string
  input: number
  output: number
  read: number
  write: number
  tokens: number
  cost: number | null
  price: 'stored' | 'estimate' | 'unknown' | 'partial' | 'included'
}
export type Daily = Usage & { day: string }
export type Client = 'Desktop' | 'VS Code' | 'CLI' | 'Exec' | 'JetBrains' | 'Cursor'
export type Session = Usage & {
  clients?: Client[]
  id: string
  project: string
  name: string
  dates: string[]
  last: string | null
}
export type Snapshot = { daily: Daily[]; sessions: Session[]; sources: string[] }
export type Limits = { daily: number; weekly: number; monthly: number; subscription: number }
export type Preferences = {
  theme: 'light' | 'dark'
  watch: boolean
  notifications: boolean
  aliases: Record<string, string>
}
export type Summary = {
  tokens: number
  unattributedTokens: number
  cost: number | null
  partial: boolean
  days: number
  sessions: number
  read: number
  write: number
  input: number
  output: number
  stored: number
  estimates: number
}
export type Item = Summary & {
  clients?: Client[]
  fullSession?: Pick<Summary, 'tokens' | 'cost' | 'partial'> & { dates: string[] }
  key: string
  name: string
  agent: string
  model: string
  project: string
  last: string
  dates: string[]
  mix: string[]
  agents: string[]
  breakdown: { name: string; tokens: number; cost: number | null; partial: boolean }[]
}
export type SeriesPoint = Summary & { day: string; end: string; split: Record<string, Summary> }
export type Filter = { from: string; to: string; agent?: string; model?: string; range?: 'all' }
export type QueryFilter = Filter | { range: 'all'; agent?: string; model?: string }
export type Insight = { title: string; detail: string; filter: Partial<Filter> }
export type Status = {
  demo: boolean
  clientCounts?: Record<string, number>
  logFiles?: { claude: number; codex: number; compressed: number; archived: number; cline: number }
  busy: boolean
  progress?: { checked: number; total: number; stage: string }
  error: string
  warning: string
  synced: string
  version: number
  timezone: string
  sources: string[]
  csrf: string
  delta: number | null
  alerts: string[]
  provider: string
}
export type Group = 'agents' | 'models' | 'sessions' | 'projects'
export type Overview = {
  current: Summary
  previous: Summary | null
  from: string
  to: string
  interval: 'day' | 'month'
  series: SeriesPoint[]
  agents: Item[]
  models: Item[]
  heat: Record<string, number>
  options: { agents: string[]; models: string[] }
  insights: Insight[]
  all: number
  limited: number
}
export type Listing = {
  items: Item[]
  count: number
  limited: number
  undated: number
  overlap: { id: string; name: string; dates: string[]; agent: string }[]
}
export const dayKey = (date = new Date()) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
export const local = (day: string) => new Date(day + 'T12:00:00')
export function shift(day: string, n: number) {
  const date = local(day)
  date.setDate(date.getDate() + n)
  return dayKey(date)
}
export const span = (a: string, b: string) =>
  Math.round((local(b).getTime() - local(a).getTime()) / 86400000) + 1
export const days = (a: string, b: string) => Array.from({ length: span(a, b) }, (_, i) => shift(a, i))
export const periodStarts = (day = dayKey()) => ({
  daily: day,
  weekly: shift(day, -((local(day).getDay() + 6) % 7)),
  monthly: day.slice(0, 7) + '-01',
})
export const agentName = (s: string) =>
  ({
    claude: 'Claude Code',
    codex: 'Codex',
    cline: 'Cline',
    gemini: 'Gemini CLI',
    copilot: 'GitHub Copilot',
    opencode: 'OpenCode',
    ollama: 'Ollama',
  })[s] || s
export const money = (n: number | null) =>
  n === null
    ? 'Unknown'
    : n > 0 && n < 0.01
      ? '<$0.01'
      : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
export const compact = (n: number) =>
  n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })
export const dateLabel = (day: string) =>
  local(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
export function groupBy<T>(rows: T[], fn: (v: T) => string) {
  return Object.groupBy(rows, fn) as Record<string, T[]>
}
