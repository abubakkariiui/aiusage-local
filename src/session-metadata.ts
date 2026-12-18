import { usage, type Event } from './usage.js'
import { DatabaseSync } from 'node:sqlite'
import { glob, readdir, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Meta } from './adapter.js'
import { hash, safeName } from './identity.js'
import { dayKey, type Client } from './shared.js'

export function clientOf(value: unknown): Client | undefined {
  if (typeof value !== 'string') return
  switch (value.toLowerCase().replaceAll('_', '-')) {
    case 'claude-desktop':
    case 'codex desktop':
    case 'codex-desktop':
    case 'codex-app':
    case 'desktop':
      return 'Desktop'
    case 'claude-vscode':
    case 'codex-vscode':
    case 'vscode':
    case 'vs-code':
      return 'VS Code'
    case 'cli':
    case 'claude-cli':
    case 'codex-cli':
    case 'codex-tui':
    case 'tui':
      return 'CLI'
    case 'codex-exec':
    case 'exec':
      return 'Exec'
    case 'jetbrains':
      return 'JetBrains'
    case 'cursor':
      return 'Cursor'
  }
}

export function projectOf(cwd: unknown) {
  if (typeof cwd !== 'string' || !cwd) return
  const windows = /^[a-z]:[\\/]/i.test(cwd)
  const dir = windows ? path.win32.normalize(cwd).replace(/\\$/, '') : cwd
  const leaf = dir.replaceAll('\\', '/').split('/').filter(Boolean).pop()
  if (!leaf || /^(?:[a-z]:[\\/]users|[\\/](?:home|users))[\\/][^\\/]+[\\/]?$/i.test(dir)) return
  const project = hash(windows ? dir[0].toUpperCase() + dir.slice(1) : dir)
  return { project, name: safeName(leaf) }
}

type ExtraSource = { agent: 'cline' | 'copilot' | 'opencode' | 'gemini'; dir: string }

export function extraSources(home: string, env: NodeJS.ProcessEnv): ExtraSource[] {
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share')
  return [
    { agent: 'gemini', dir: path.join(home, '.gemini', 'tmp') },
    { agent: 'cline', dir: path.join(home, '.cline', 'data', 'sessions') },
    {
      agent: 'copilot',
      dir: path.join(env.COPILOT_HOME || path.join(home, '.copilot'), 'session-state'),
    },
    { agent: 'opencode', dir: path.join(data, 'opencode', 'opencode.db') },
  ]
}

function info(cwd: unknown, dates: Set<string>, client?: Client): Meta {
  return {
    ...(projectOf(cwd) ?? { project: 'unknown', name: 'Unknown project' }),
    dates: [...dates].sort(),
    clients: client ? [client] : [],
  }
}

function recordDay(dates: Set<string>, value: string | number) {
  const when = new Date(value)
  if (value != null && Number.isFinite(when.getTime())) dates.add(dayKey(when))
}

async function cline(dir: string, id: string, signal: AbortSignal) {
  const base = path.join(dir, id, id)
  const read = async (suffix: string) =>
    JSON.parse(await readFile(base + suffix, { encoding: 'utf8', signal }))
  const session = await read('.json')
  const log = await read('.messages.json')
  const dates = new Set<string>()
  const events: Event[] = []
  for (const m of log.messages) {
    const u = m?.metrics
    if (!u) continue
    const event = usage(
      m.modelInfo?.modelId ?? session.model,
      m.ts,
      {
        input: u.inputTokens ?? 0,
        output: u.outputTokens ?? 0,
        read: u.cacheReadTokens ?? 0,
        write: u.cacheWriteTokens ?? 0,
      },
      u.cost,
    )
    if (event) {
      events.push(event)
      recordDay(dates, m.ts)
    }
  }
  return { ...info(session.cwd ?? session.workspace_root, dates, clientOf(session.source)), events }
}

async function copilot(dir: string, id: string, signal: AbortSignal) {
  const base = path.join(dir, id)
  const text = await readFile(path.join(base, 'events.jsonl'), { encoding: 'utf8', signal })
  const dates = new Set<string>()
  const shutdown = new Set<string>()
  const events: Event[] = [],
    legacy: Event[] = []
  let cwd
  let client: Client | undefined = existsSync(path.join(base, 'vscode.metadata.json'))
    ? 'VS Code'
    : undefined
  for (const line of text.split('\n')) {
    if (!line.includes('session.')) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type === 'session.start') {
      cwd = event.data?.context?.cwd
      client ??= clientOf(event.data?.source)
    }
    const items =
      event?.type === 'session.usage_record'
        ? [event.data?.usage]
        : event?.type === 'session.shutdown'
          ? Object.entries(event.data?.modelMetrics ?? {}).map(([model, m]) => ({
              ...(m as { usage: object }).usage,
              model,
            }))
          : []
    for (const u of items) {
      if (!u) continue
      const read = u.cacheReadTokens ?? 0,
        write = u.cacheWriteTokens ?? 0
      const row = usage(
        u.model,
        event.timestamp,
        {
          input: Math.max(0, (u.inputTokens ?? 0) - read - write),
          output: u.outputTokens ?? 0,
          read,
          write,
        },
        undefined,
        u.apiCallId,
      )
      if (!row) continue
      if (event.type === 'session.shutdown') {
        legacy.push(row)
        recordDay(shutdown, event.timestamp)
      } else {
        events.push(row)
        recordDay(dates, event.timestamp)
      }
    }
  }
  return {
    ...info(cwd, dates.size ? dates : shutdown, client),
    events: events.length ? events : legacy,
  }
}

// Only read the usage columns. Never copy message bodies or include user messages.
function openCode(file: string) {
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
  const entries = new Map<string, Meta>()
  try {
    const rows = db.prepare(`
      SELECT session_id, time_created, json_extract(data, '$.path.cwd') cwd,
        json_extract(data, '$.modelID') model, json_extract(data, '$.providerID') provider,
        json_extract(data, '$.cost') cost, json_extract(data, '$.tokens') tokens
      FROM message WHERE json_valid(data) AND json_extract(data, '$.role') = 'assistant'
    `)
    for (const row of rows.iterate()) {
      if (typeof row.tokens !== 'string' || typeof row.model !== 'string') continue
      const { input, output, reasoning = 0, cache } = JSON.parse(row.tokens)
      const read = cache?.read ?? 0,
        write = cache?.write ?? 0
      if (![input, output, reasoning, read, write].every((n) => Number.isSafeInteger(n) && n >= 0))
        continue
      if (!input && !output && !reasoning && !read && !write) continue
      const when = new Date(Number(row.time_created))
      if (!Number.isFinite(when.getTime())) continue
      const day = dayKey(when)
      const key = 'opencode:' + row.session_id
      const item = entries.get(key) ?? info(row.cwd, new Set())
      if (!item.dates.includes(day)) item.dates.push(day)
      item.events ??= []
      const free =
        row.cost === 0 &&
        row.provider === 'opencode' &&
        (row.model.endsWith('-free') || row.model === 'big-pickle')
      const event = usage(
        row.model,
        when.getTime(),
        { input, output: output + reasoning, read, write },
        free || Number(row.cost) > 0 ? row.cost : undefined,
      )
      if (event) item.events.push(event)
      entries.set(key, item)
    }
    for (const item of entries.values()) item.dates.sort()
    return entries
  } finally {
    db.close()
  }
}

type Cached = { stamp: string; entries: Map<string, Meta> }
export async function extraMetadata(
  { agent, dir }: ExtraSource,
  signal: AbortSignal,
  previous?: Cached,
): Promise<Cached | undefined> {
  try {
    if (agent === 'gemini') {
      if (!existsSync(dir)) return
      const files: string[] = []
      for await (const f of glob('*/chats/session-*.{json,jsonl}', { cwd: dir })) files.push(f)
      const stamp = hash(
        (
          await Promise.all(
            files.map(async (f) => {
              const s = await stat(path.join(dir, f))
              return f + ':' + s.size + ':' + s.mtimeMs
            }),
          )
        ).join('|'),
      )
      if (previous?.stamp === stamp) return previous
      const entries = new Map<string, Meta>()
      for (const file of files) {
        const text = await readFile(path.join(dir, file), { encoding: 'utf8', signal })
        const lines = file.endsWith('.jsonl') ? text.split('\n') : [text]
        const dates = new Set<string>(),
          events: Event[] = []
        let id = file,
          cwd
        for (const line of lines) {
          if (!line.trim()) continue
          let r
          try {
            r = JSON.parse(line)
          } catch {
            continue
          }
          if (!r) continue
          id = r.sessionId ?? id
          cwd ??= r.directories?.[0]
          for (const message of r.messages ?? [r]) {
            const t = message?.tokens
            if (!t || message.type !== 'gemini') continue
            const read = t.cached ?? 0
            const row = usage(
              message.model,
              message.timestamp,
              {
                input: Math.max(0, (t.input ?? 0) - read) + (t.tool ?? 0),
                output: (t.output ?? 0) + (t.thoughts ?? 0),
                read,
                write: 0,
              },
              undefined,
              message.id,
              t.total || undefined,
            )
            if (row) {
              events.push(row)
              recordDay(dates, row.last)
            }
          }
        }
        if (events.length) entries.set('gemini:' + id, { ...info(cwd, dates, 'CLI'), events })
      }
      return { stamp, entries }
    }
    const ids =
      agent === 'opencode'
        ? []
        : (await readdir(dir, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
            .map((entry) => entry.name)
    const files =
      agent === 'opencode'
        ? [dir, dir + '-wal']
        : ids.flatMap((id) =>
            (agent === 'cline'
              ? [id + '.json', id + '.messages.json']
              : ['events.jsonl', 'vscode.metadata.json']
            ).map((file) => path.join(dir, id, file)),
          )
    const stamps = await Promise.all(
      files.map(async (file) => {
        const s = await stat(file).catch(() => undefined)
        return s ? file + ':' + s.size + ':' + s.mtimeMs : ''
      }),
    )
    if (!stamps.some(Boolean)) return
    const stamp = hash(stamps.join('|'))
    if (stamp === previous?.stamp) return previous
    if (agent === 'opencode') return { stamp, entries: openCode(dir) }
    const entries = new Map<string, Meta>()
    for (const id of ids) {
      signal.throwIfAborted()
      try {
        const entry = await (agent === 'cline' ? cline : copilot)(dir, id, signal)
        entries.set((agent === 'cline' ? 'cline:cli:' : 'copilot:') + id, entry)
      } catch {
        // Sessions can be in progress or lack an optional metadata file.
        signal.throwIfAborted()
      }
    }
    return { stamp, entries }
  } catch {
    signal.throwIfAborted()
    // Older schemas and unavailable optional stores must not prevent other sources from syncing.
    return
  }
}
