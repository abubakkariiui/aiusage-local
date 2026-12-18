import { createReadStream, realpathSync, existsSync } from 'node:fs'
import { stat, readdir, readFile } from 'node:fs/promises'
import { createZstdDecompress } from 'node:zlib'
import path from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { dayKey } from './shared.js'
import { hash, safeName, SourceError, type Meta } from './adapter.js'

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
// Resolve overrides here, before the native reader changes working directory.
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
    childEnv,
    explicitClaude: !!env.CLAUDE_CONFIG_DIR || homes.length > 1 || !!env.XDG_CONFIG_HOME,
  }
}
export function sources(env = process.env) {
  return discovery(env).roots
}

// Match the native reader's session IDs so metadata can join the reported usage.
function sessionLabel(agent: Source['agent'], dir: string, file: string) {
  const parts = path.relative(dir, file).split(path.sep)
  if (agent === 'cline') return 'task:' + parts[0]
  if (agent === 'codex') return parts.join('/').replace(/\.jsonl(?:\.zst)?$/, '')
  if (parts.length === 2) return parts[1].slice(0, -6)
  const subagents = parts.indexOf('subagents', 2)
  return subagents >= 2 ? parts[subagents - 1] : (parts.at(-2) ?? 'unknown')
}

type FileInfo = { stamp: string; info: Meta; skipped: number }
async function clineMetadata(file: string, signal: AbortSignal) {
  const text = await readFile(file, { encoding: 'utf8', signal })
  const dates = new Set<string>()
  const info: Meta = { project: 'unknown', name: 'Unknown project', dates: [] }
  let records
  try {
    records = JSON.parse(text)
  } catch {
    return { info, skipped: 1 }
  }
  if (!Array.isArray(records)) return { info, skipped: 1 }
  for (const row of records) {
    if (row?.type !== 'say' || row.say !== 'api_req_started' || row.partial || !row.modelInfo?.modelId)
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
  }
  info.dates = [...dates].sort()
  return { info, skipped: 0 }
}
async function metadata(file: string, signal: AbortSignal): Promise<Omit<FileInfo, 'stamp'>> {
  const dates = new Set<string>(),
    projects = new Map<string, string>()
  let skipped = 0
  const input = createReadStream(file, { signal })
  const stream = file.endsWith('.zst') ? input.compose(createZstdDecompress()) : input
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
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
      if (typeof cwd === 'string' && cwd) {
        const leaf = cwd.replaceAll('\\', '/').split('/').filter(Boolean).pop()
        if (leaf && !/^(?:[a-z]:[\\/]users|[\\/](?:home|users))[\\/][^\\/]+[\\/]?$/i.test(cwd))
          projects.set(hash(cwd), safeName(leaf))
      }
      if (row.message?.usage || (row.payload?.type === 'token_count' && row.payload.info)) {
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
  return { info: { dates: [...dates].sort(), name, project }, skipped }
}
export class Scanner {
  private cache = new Map<string, FileInfo>()
  signature = ''
  private committed = new Map<string, FileInfo>()
  commit(signature: string) {
    this.committed = new Map(this.cache)
    this.signature = signature
  }
  async scan(signal: AbortSignal, env = process.env) {
    const meta = new Map<string, Meta>(),
      seen = new Set<string>(),
      stamps: string[] = [],
      found: string[] = []
    const { roots, childEnv, explicitClaude } = discovery(env)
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
        // Prefer active to archived, and restored JSONL to its compressed twin, as ccusage does.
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
          const info = await stat(file)
          const stamp = info.mtimeMs + ':' + info.size + ':' + info.ino
          stamps.push(file + stamp)
          seen.add(file)
          if (this.cache.get(file)?.stamp !== stamp) {
            this.cache.set(file, {
              stamp,
              ...(await (agent === 'cline' ? clineMetadata : metadata)(file, signal)),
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
                  project: old.project === item.project ? item.project : 'unknown',
                  name: old.project === item.project ? item.name : 'Unknown project',
                  dates: [...new Set([...item.dates, ...old.dates])].sort(),
                }
              : item,
          )
        }
      }
    } catch (e) {
      if (e instanceof SourceError) throw e
      throw new SourceError('Inaccessible usage directory. Check read permissions.')
    }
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
