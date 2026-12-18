import type { Store } from './database.js'
import { glob, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dayKey } from './shared.js'
import type { Meta } from './adapter.js'
import { hash, safeName } from './identity.js'
import { projectOf } from './session-metadata.js'

export type ChatUsage = {
  request: string
  model: string
  input: number
  output: number
  last: string
}

// VS Code stores a snapshot followed by patches. Read only request/result fields,
// never replay arbitrary property paths or sum intermediate streaming updates.
type Request = {
  requestId?: string
  timestamp?: number
  agent?: { extensionId?: { value?: string } }
  modelId?: string
  result?: {
    usage?: { promptTokens?: number; completionTokens?: number }
    metadata?: { promptTokens?: number; outputTokens?: number; resolvedModel?: string }
  }
}

function requests(text: string, jsonLines: boolean) {
  let rows: Request[] = []
  // Legacy .json files are single, often indented documents. Only .jsonl
  // stores one patch per line.
  for (const line of jsonLines ? text.split('\n') : [text.trimStart()]) {
    if (!line.trim()) continue
    // Response patches may contain large tool outputs. Only request and result updates matter.
    if (/^\{"kind":[12],"k":\["requests",\d+,"(?!result")/.test(line)) continue
    let patch
    try {
      patch = JSON.parse(line)
    } catch {
      continue
    }
    if (patch?.kind === 0 || Array.isArray(patch?.requests)) {
      const initial = patch.v?.requests ?? patch.requests
      if (Array.isArray(initial)) rows = initial
      continue
    }
    if (!Array.isArray(patch?.k) || patch.k[0] !== 'requests') continue
    const [, index, field] = patch.k
    if (patch.k.length === 1 && Array.isArray(patch.v)) {
      if (patch.kind === 1) rows = patch.v
      if (patch.kind === 2) {
        if (Number.isInteger(patch.i) && patch.i >= 0 && patch.i < rows.length)
          rows.length = patch.i
        for (const row of patch.v) rows.push(row)
      }
    } else if (Number.isInteger(index) && rows[index] && patch.kind === 1) {
      if (patch.k.length === 2) rows[index] = patch.v
      if (patch.k.length === 3 && field === 'result' && typeof rows[index] === 'object')
        rows[index].result = patch.v
    }
  }
  const usage: ChatUsage[] = []
  for (const row of rows) {
    if (
      row?.agent?.extensionId?.value !== 'GitHub.copilot-chat' ||
      typeof row.requestId !== 'string' ||
      !row.requestId
    )
      continue
    const result = row.result
    const input = result?.usage?.promptTokens ?? result?.metadata?.promptTokens
    const output = result?.usage?.completionTokens ?? result?.metadata?.outputTokens
    if (
      input == null ||
      output == null ||
      !Number.isSafeInteger(input + output) ||
      !Number.isSafeInteger(input) ||
      input < 0 ||
      output < 0 ||
      input + output === 0
    )
      continue
    const when = new Date(row.timestamp ?? NaN)
    if (!Number.isFinite(when.getTime())) continue
    const model =
      result?.metadata?.resolvedModel || row.modelId?.replace(/^copilot\//, '') || 'auto'
    usage.push({
      request: hash(row.requestId),
      model: safeName(model),
      input,
      output,
      last: when.toISOString(),
    })
  }
  return usage
}

type Cached = { stamp: string; info: Meta }
export class ChatScanner {
  constructor(private store?: Store) {}
  cache = new Map<string, Cached>()
  async scan(appData: string, meta: Map<string, Meta>, stamps: string[], signal: AbortSignal) {
    const next = new Map<string, Cached>()
    for (const editor of ['Code', 'Code - Insiders']) {
      const cwd = path.join(appData, editor, 'User')
      if (!existsSync(cwd)) continue
      const patterns = [
        'workspaceStorage/*/chatSessions/*.{jsonl,json}',
        'globalStorage/emptyWindowChatSessions/*.{jsonl,json}',
      ]
      for await (const relative of glob(patterns, { cwd })) {
        signal.throwIfAborted()
        const file = path.join(cwd, relative)
        const id = path.parse(file).name
        const key = 'copilot:' + id
        if (meta.get(key)?.events?.length) continue
        try {
          const s = await stat(file)
          const jsonLines = file.endsWith('.jsonl')
          // Re-read snapshots cached as empty by the former line-based parser.
          const stamp = (jsonLines ? '' : 'json:') + hash(file) + ':' + s.size + ':' + s.mtimeMs
          let cached = this.cache.get(file) ?? this.store?.cached<Cached>(hash(file))
          if (cached?.stamp !== stamp) {
            const chat = requests(await readFile(file, { encoding: 'utf8', signal }), jsonLines)
            const workspace = path.join(path.dirname(file), '..', 'workspace.json')
            let project
            try {
              const folder = JSON.parse(
                await readFile(workspace, { encoding: 'utf8', signal }),
              ).folder
              if (typeof folder === 'string' && folder.startsWith('file:'))
                project = projectOf(fileURLToPath(folder))
            } catch {
              /* Empty windows and remote workspaces may not have a local folder. */
            }
            const dates = [...new Set(chat.map((r) => dayKey(new Date(r.last))))].sort()
            cached = {
              stamp,
              info: {
                ...projectFallback,
                ...project,
                dates,
                clients: ['VS Code'],
                events: chat.map((r) => ({ ...r, read: 0, write: 0, tokens: r.input + r.output })),
              },
            }
          }
          next.set(file, cached)
          if (cached.info.events?.length) {
            meta.set(key, cached.info)
            stamps.push(stamp)
          }
        } catch {
          signal.throwIfAborted()
        }
      }
    }
    this.cache = next
  }
}
const projectFallback = { project: 'unknown', name: 'Unknown project' }
