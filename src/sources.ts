import { createReadStream } from 'node:fs'
import { stat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { dayKey } from './shared.js'
import { hash, safeName, SourceError, type Meta } from './adapter.js'

export function sources(env = process.env) {
  const home = env.HOME || homedir()
  const claude = env.CLAUDE_CONFIG_DIR?.split(',')
    .map((x) => x.trim())
    .filter(Boolean) ?? [
    path.join(home, '.claude'),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'claude'),
  ]
  return [
    ...claude.map((d) => ({
      agent: 'claude',
      dir: path.resolve(d, path.basename(d) === 'projects' ? '.' : 'projects'),
    })),
    { agent: 'codex', dir: path.resolve(env.CODEX_HOME || path.join(home, '.codex'), 'sessions') },
  ]
}
type FileInfo = { stamp: string; info: Meta; skipped: number }
async function metadata(file: string, signal: AbortSignal): Promise<Omit<FileInfo, 'stamp'>> {
  const dates = new Set<string>(),
    projects = new Map<string, string>()
  let skipped = 0
  const stream = createReadStream(file, { signal })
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
      if (row.message?.usage || row.payload?.type === 'token_count') {
        const when = new Date(row.timestamp)
        if (Number.isFinite(when.getTime())) dates.add(dayKey(when))
      }
    }
  } finally {
    stream.destroy()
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
    const validClaude: string[] = []
    let skipped = 0
    try {
      for (const { agent, dir } of sources(env)) {
        try {
          if (!(await stat(dir)).isDirectory()) throw new Error()
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw e
        }
        if (agent === 'claude') validClaude.push(dir)
        found.push(agent)
        for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
          signal.throwIfAborted()
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
          const file = path.join(entry.parentPath, entry.name)
          const info = await stat(file)
          const stamp = info.mtimeMs + ':' + info.size + ':' + info.ino
          stamps.push(file + stamp)
          seen.add(file)
          if (this.cache.get(file)?.stamp !== stamp) {
            this.cache.set(file, { stamp, ...(await metadata(file, signal)) })
          }
          const label = (
            agent === 'claude' ? entry.name : path.relative(dir, file).replaceAll('\\', '/')
          ).slice(0, -6)
          const key = agent + ':' + label
          const cached = this.cache.get(file)!
          skipped += cached.skipped
          const item = cached.info
          const old = meta.get(key)
          meta.set(
            key,
            old
              ? {
                  project: 'unknown',
                  name: 'Unknown project',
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
    const childEnv = { ...env }
    if (env.CLAUDE_CONFIG_DIR) {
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
      skipped,
      found,
      env: childEnv,
      since: this.signature && changed && !unknown ? since : undefined,
      signature: hash(stamps.sort().join('|') + dayKey()),
    }
  }
}
