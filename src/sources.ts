import { usage as makeEvent, parseEvent, type Cursor, type Event } from './usage.js'
import { ChatScanner } from './vscode-chat.js'
import { createReadStream, realpathSync, existsSync } from 'node:fs'
import type { Store } from './database.js'
import { open, stat, readdir, readFile } from 'node:fs/promises'
import { createZstdDecompress } from 'node:zlib'
import path from 'node:path'
import { homedir } from 'node:os'
import { StringDecoder } from 'node:string_decoder'
import { dayKey, agentName, type Status, type Client } from './shared.js'
import { clientOf, projectOf, extraSources, extraMetadata } from './session-metadata.js'
import { hash } from './identity.js'
import { SourceError, type Meta } from './adapter.js'

type Source = { agent: 'claude' | 'codex' | 'cline'; dir: string; root: string }

function uniquePaths(paths: string[]) {
  const out = new Map<string, string>()
  for (const item of paths) {
    const dir = path.resolve(item)
    let key = dir
    try {
      key = realpathSync.native(dir)
    } catch {
      /* Watch directories created later. */
    }
    out.set(process.platform === 'win32' ? key.toLowerCase() : key, dir)
  }
  return [...out.values()]
}

// VS Code uses the Windows profile while a terminal can have a separate HOME.
// Resolve overrides before scanning.
function discovery(env: NodeJS.ProcessEnv) {
  const home = env.HOME || env.USERPROFILE || homedir()
  const homes = uniquePaths(
    process.platform === 'win32' && env.USERPROFILE ? [home, env.USERPROFILE] : [home],
  )
  const list = (value: string | undefined, defaults: string[]) => {
    const custom = value
      ?.split(',')
      .map((v) => v.trim())
      .filter(Boolean)
    return uniquePaths(
      custom?.length
        ? custom.map((v) => (/^~([\\/]|$)/.test(v) ? path.join(home, v.slice(1)) : v))
        : defaults,
    )
  }
  const claude = list(
    env.CLAUDE_CONFIG_DIR,
    homes.flatMap((d) => [
      path.join(d, '.claude'),
      path.join(env.XDG_CONFIG_HOME || path.join(d, '.config'), 'claude'),
    ]),
  )
  const codex = list(
    env.CODEX_HOME,
    homes.map((d) => path.join(d, '.codex')),
  )
  const appData =
    process.platform === 'win32'
      ? env.APPDATA || path.join(env.USERPROFILE || home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME || path.join(home, '.config')
  const cline = list(
    env.CLINE_DATA_DIR,
    ['Code', 'Code - Insiders'].map((editor) =>
      path.join(appData, editor, 'User', 'globalStorage', 'saoudrizwan.claude-dev'),
    ),
  )
  const roots: Source[] = []
  for (const dir of uniquePaths(
    claude.map((d) => (path.basename(d) === 'projects' ? d : path.join(d, 'projects'))),
  ))
    roots.push({ agent: 'claude', dir, root: dir })
  for (const root of codex) {
    const active = path.join(root, 'sessions')
    const archive = path.join(root, 'archived_sessions')
    if (
      env.CODEX_HOME?.trim() &&
      existsSync(root) &&
      !existsSync(active) &&
      !existsSync(archive) &&
      (path.basename(root) === 'sessions' || path.basename(root) === 'archived_sessions')
    ) {
      roots.push({ agent: 'codex', dir: root, root })
    } else {
      roots.push({ agent: 'codex', dir: active, root }, { agent: 'codex', dir: archive, root })
    }
  }
  for (const root of cline) roots.push({ agent: 'cline', dir: path.join(root, 'tasks'), root })
  const childEnv = { ...env }
  if (env.CODEX_HOME || homes.length > 1) childEnv.CODEX_HOME = codex.join(',')
  if (env.CLINE_DATA_DIR) childEnv.CLINE_DATA_DIR = cline.join(',')
  return {
    roots,
    appData,
    extra: extraSources(home, env),
    childEnv,
    explicitClaude: !!env.CLAUDE_CONFIG_DIR || homes.length > 1 || !!env.XDG_CONFIG_HOME,
  }
}
export function sources(env = process.env) {
  const { roots, extra } = discovery(env)
  return [...roots, ...extra]
}

// Keep session identifiers stable across reader upgrades.
function sessionLabel(agent: Source['agent'], dir: string, file: string) {
  const parts = path.relative(dir, file).split(path.sep)
  if (agent === 'cline') return 'task:' + parts[0]
  if (agent === 'codex') return parts.join('/').replace(/\.jsonl(?:\.zst)?$/, '')
  if (parts.length === 2) return parts[1].slice(0, -6)
  const subagents = parts.indexOf('subagents', 2)
  return subagents >= 2 ? parts[subagents - 1] : (parts.at(-2) ?? 'unknown')
}

type FileInfo = {
  stamp: string
  info: Meta
  skipped: number
  cursor?: Cursor
  offset?: number
  guard?: string
  projects?: [string, string][]
}

// Check the bytes at both ends of the previous log before resuming an append.
async function guard(file: string, size: number) {
  if (!size) return
  const fd = await open(file, 'r')
  try {
    const length = Math.min(4096, size)
    const bytes = Buffer.alloc(length * 2)
    await fd.read(bytes, 0, length, 0)
    await fd.read(bytes, length, length, size - length)
    if (bytes.at(-1) === 10) return hash(bytes.toString('base64'))
  } finally {
    await fd.close()
  }
}
async function clineMetadata(file: string, signal: AbortSignal) {
  const text = await readFile(file, { encoding: 'utf8', signal })
  const dates = new Set<string>()
  const info: Meta = {
    project: 'unknown',
    name: 'Unknown project',
    dates: [],
    clients: ['VS Code'],
    events: [],
  }
  let records
  try {
    records = JSON.parse(text)
  } catch {
    return { info, skipped: 1 }
  }
  if (!Array.isArray(records)) return { info, skipped: 1 }
  for (const row of records) {
    if (
      row?.type !== 'say' ||
      row.say !== 'api_req_started' ||
      row.partial ||
      !row.modelInfo?.modelId
    )
      continue
    const when = new Date(row.ts)
    if (!Number.isFinite(when.getTime())) continue
    let usage
    try {
      usage = JSON.parse(row.text)
    } catch {
      continue
    }
    const counts = [usage?.tokensIn, usage?.tokensOut, usage?.cacheReads, usage?.cacheWrites]
    if (counts.every((n) => Number.isSafeInteger(n) && n >= 0) && counts.some((n) => n > 0))
      dates.add(dayKey(when))
    const e = makeEvent(
      row.modelInfo.modelId,
      row.ts,
      {
        input: usage.tokensIn ?? 0,
        output: usage.tokensOut ?? 0,
        read: usage.cacheReads ?? 0,
        write: usage.cacheWrites ?? 0,
      },
      usage.cost,
    )
    if (e) info.events!.push(e)
  }
  info.dates = [...dates].sort()
  return { info, skipped: 0 }
}
// JSONL records end at LF. readline also splits at U+2028/U+2029 inside valid strings.
async function* jsonLines(stream: AsyncIterable<Buffer>) {
  const decoder = new StringDecoder('utf8')
  let pending = ''
  for await (const chunk of stream) {
    const lines = decoder.write(chunk).split('\n')
    if (lines.length === 1) {
      pending += lines[0]
      continue
    }
    yield pending + lines[0]
    for (let i = 1; i < lines.length - 1; i++) yield lines[i]
    pending = lines[lines.length - 1]
  }
  yield pending + decoder.end()
}

async function metadata(
  file: string,
  signal: AbortSignal,
  size: number,
  previous?: FileInfo,
): Promise<Omit<FileInfo, 'stamp'>> {
  const prior =
    previous?.offset &&
    previous.guard &&
    previous.offset < size &&
    (await guard(file, previous.offset)) === previous.guard
      ? previous
      : undefined
  const dates = new Set<string>(prior?.info.dates),
    projects = new Map<string, string>(prior?.projects)
  let skipped = prior?.skipped ?? 0
  const state: Cursor = { ...prior?.cursor },
    events: Event[] = [...(prior?.info.events ?? [])]
  const clients = new Set<Client>(prior?.info.clients)
  const input = createReadStream(file, {
    signal,
    start: prior?.offset ?? 0,
    end: Math.max(0, size - 1),
  })
  const stream = file.endsWith('.zst') ? input.compose(createZstdDecompress()) : input
  try {
    for await (const line of jsonLines(stream)) {
      if (!line.trim()) continue
      let row
      try {
        row = JSON.parse(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line)
      } catch {
        // A writer may still be appending this record. The next file stamp triggers a retry.
        skipped++
        continue
      }
      if (!row) continue
      const cwd =
        row.cwd ??
        (row.type === 'session_meta' || row.type === 'turn_context' ? row.payload?.cwd : undefined)
      const project = projectOf(cwd)
      if (project) projects.set(project.project, project.name)
      const client =
        row.type === 'session_meta'
          ? (clientOf(row.payload?.originator) ?? clientOf(row.payload?.source))
          : clientOf(row.entrypoint)
      if (client) clients.add(client)
      const event = parseEvent(row, state)
      if (event) {
        if (row.type === 'token_usage_record' && !state.records) {
          if (state.forked) events.length = 0
          state.records = true
        }
        events.push(event)
      }
      if (
        event ||
        row.message?.usage ||
        (row.payload?.type === 'token_count' && row.payload.info)
      ) {
        const when = new Date(row.timestamp)
        if (Number.isFinite(when.getTime())) dates.add(dayKey(when))
      }
    }
  } catch (error) {
    if (
      !String((error as NodeJS.ErrnoException).code).startsWith('ZSTD_') &&
      (error as NodeJS.ErrnoException).code !== 'Z_BUF_ERROR'
    )
      throw error
    skipped++
  } finally {
    stream.destroy()
    input.destroy()
  }
  const [project, name] = projects.size === 1 ? [...projects][0] : ['unknown', 'Unknown project']
  return {
    info: { dates: [...dates].sort(), name, project, clients: [...clients], events },
    skipped,
    projects: [...projects],
    cursor: state,
    offset: size,
    guard: file.endsWith('.zst') ? undefined : await guard(file, size),
  }
}
export class Scanner {
  private chats: ChatScanner
  constructor(private store?: Store) {
    this.chats = new ChatScanner(store)
  }
  index() {
    const result = new Map<string, { stamp: string }>()
    for (const [file, value] of this.cache) result.set(hash(file), value)
    for (const [file, value] of this.chats.cache) result.set(hash(file), value)
    return result
  }
  private extraCache = new Map<string, { stamp: string; entries: Map<string, Meta> }>()
  private cache = new Map<string, FileInfo>()
  signature = ''
  private committed = new Map<string, FileInfo>()
  commit(signature: string) {
    this.committed = new Map(this.cache)
    this.signature = signature
  }
  async scan(
    signal: AbortSignal,
    env = process.env,
    progress?: (value: NonNullable<Status['progress']>) => void,
  ) {
    const files: { file: string; label: string; agent: Source['agent'] }[] = []
    let checked = 0
    const meta = new Map<string, Meta>(),
      seen = new Set<string>(),
      stamps: string[] = [],
      found: string[] = []
    const { roots, extra, appData, childEnv, explicitClaude } = discovery(env)
    const validClaude: string[] = []
    const rollouts = new Set<string>()
    const logFiles = { claude: 0, codex: 0, compressed: 0, archived: 0, cline: 0 }
    let skipped = 0
    try {
      for (const { agent, dir, root } of roots) {
        try {
          if (!(await stat(dir)).isDirectory()) throw new Error()
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw e
        }
        if (agent === 'claude') validClaude.push(dir)
        found.push(agent)
        const entries = await readdir(dir, { recursive: true, withFileTypes: true })
        // Prefer active to archived, and restored JSONL to its compressed twin.
        if (agent === 'codex')
          entries.sort((a, b) => Number(a.name.endsWith('.zst')) - Number(b.name.endsWith('.zst')))
        for (const entry of entries) {
          signal.throwIfAborted()
          if (!entry.isFile()) continue
          const compressed = agent === 'codex' && entry.name.endsWith('.jsonl.zst')
          if (
            agent === 'cline'
              ? entry.name !== 'ui_messages.json' || path.dirname(entry.parentPath) !== dir
              : !entry.name.endsWith('.jsonl') && !compressed
          )
            continue
          const file = path.join(entry.parentPath, entry.name)
          const label = sessionLabel(agent, dir, file)
          if (agent === 'codex') {
            const id = root + '\0' + label
            if (rollouts.has(id)) continue
            rollouts.add(id)
            if (compressed) logFiles.compressed++
            if (path.basename(dir) === 'archived_sessions') logFiles.archived++
          }
          logFiles[agent]++
          files.push({ file, label, agent })
        }
      }
      for (const { file, label, agent } of files) {
        signal.throwIfAborted()
        progress?.({ checked, total: files.length, stage: 'Reading ' + agentName(agent) + ' logs' })
        const info = await stat(file)
        const stamp =
          'v1:' + info.ino + ':' + info.birthtimeMs + ':' + info.size + ':' + info.mtimeMs
        stamps.push(file + stamp)
        seen.add(file)
        const oldFile = this.cache.get(file) ?? this.store?.cached<FileInfo>(hash(file))
        if (oldFile?.stamp === stamp) this.cache.set(file, oldFile)
        else {
          const previous = oldFile?.stamp.startsWith(
            'v1:' + info.ino + ':' + info.birthtimeMs + ':',
          )
            ? oldFile
            : undefined
          this.cache.set(file, {
            stamp,
            ...(agent === 'cline'
              ? await clineMetadata(file, signal)
              : await metadata(file, signal, info.size, previous)),
          })
        }
        const key = agent + ':' + label
        const cached = this.cache.get(file)!
        skipped += cached.skipped
        const item = cached.info
        const old = meta.get(key)
        meta.set(
          key,
          old
            ? {
                events: [...(old.events ?? []), ...(item.events ?? [])],
                clients: [...new Set([...(old.clients ?? []), ...(item.clients ?? [])])],
                project: old.project === item.project ? item.project : 'unknown',
                name: old.project === item.project ? item.name : 'Unknown project',
                dates: [...new Set([...item.dates, ...old.dates])].sort(),
              }
            : item,
        )
        checked++
      }
    } catch (e) {
      if (e instanceof SourceError) throw e
      throw new SourceError('Inaccessible usage directory. Check read permissions.')
    }
    progress?.({ checked, total: files.length, stage: 'Checking other local sources' })
    const extraSeen = new Set<string>()
    for (const source of extra) {
      signal.throwIfAborted()
      const result = await extraMetadata(source, signal, this.extraCache.get(source.dir))
      if (!result) continue
      extraSeen.add(source.dir)
      this.extraCache.set(source.dir, result)
      stamps.push(source.dir + result.stamp)
      for (const [key, info] of result.entries) meta.set(key, info)
    }
    progress?.({ checked, total: files.length, stage: 'Checking VS Code chats' })
    await this.chats.scan(appData, meta, stamps, signal)
    for (const dir of this.extraCache.keys()) if (!extraSeen.has(dir)) this.extraCache.delete(dir)
    for (const file of this.cache.keys()) if (!seen.has(file)) this.cache.delete(file)
    if (explicitClaude) {
      if (validClaude.length) childEnv.CLAUDE_CONFIG_DIR = validClaude.join(',')
      else childEnv.CLAUDE_CONFIG_DIR = ''
    }
    // Include both old and new dates for rotations, truncations and removals.
    let since = dayKey(),
      changed = false,
      unknown = false
    for (const file of new Set([...this.committed.keys(), ...seen])) {
      const before = this.committed.get(file),
        after = this.cache.get(file)
      if (before?.stamp === after?.stamp) continue
      changed = true
      for (const item of [before, after])
        if (item) {
          const first = item.info.dates[0]
          if (!first) unknown = true
          else if (first < since) since = first
        }
    }
    return {
      meta,
      logFiles,
      skipped,
      found,
      env: childEnv,
      since: this.signature && changed && !unknown ? since : undefined,
      signature: hash(stamps.sort().join('|') + dayKey()),
    }
  }
}
