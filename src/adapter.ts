import { z } from 'zod'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  access,
  mkdtemp,
  rm,
  writeFile,
  rmdir,
  chmod,
  copyFile,
  mkdir,
  constants,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { type Snapshot, type Usage, agentName } from './shared.js'

export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)
export type Meta = { dates: string[]; project: string; name: string }
export class SourceError extends Error {}
const count = z.int().nonnegative()
const usd = z.number().nonnegative()
const metrics = {
  inputTokens: count,
  outputTokens: count,
  cacheCreationTokens: count,
  cacheReadTokens: count,
}
const totals = z.object({ ...metrics, totalTokens: count, totalCost: usd.nullish() })
const breakdown = z.object({
  ...metrics,
  modelName: z.string().min(1),
  cost: usd.nullish(),
  storedCost: usd.nullish(),
  missingPricing: z.boolean().optional(),
  totalTokens: count.optional(),
})
const agent = totals.extend({
  agent: z.string().regex(/^[a-z0-9-]{1,32}$/i),
  modelBreakdowns: z.array(breakdown).min(1),
})
const contract = z.object({
  totals,
  daily: z.array(totals.extend({ period: z.iso.date(), agents: z.array(agent) })),
  session: z.array(
    agent.extend({
      period: z.string().min(1),
      metadata: z.object({ lastActivity: z.iso.datetime({ offset: true }).nullish() }).optional(),
    }),
  ),
})
export function safeName(value: string) {
  return /^[\p{L}\p{N}_. +:@()-]{1,96}$/u.test(value) &&
    !/(?:sk-|gh[pousr]_|api[_-]?key|token=|password|^[a-z]:|[a-zA-Z0-9]{38})/i.test(value)
    ? value
    : 'redacted'
}
function validateTotals(
  rows: Usage[],
  expected: z.infer<typeof totals>,
  scope: 'model' | 'agent' | 'daily',
) {
  if (rows.reduce((n, r) => n + r.tokens, 0) !== expected.totalTokens)
    throw new SourceError(`Could not reconcile ccusage ${scope} token totals.`)
  if (
    expected.totalCost != null &&
    rows.every((r) => r.cost !== null || r.price === 'included') &&
    Math.abs(rows.reduce((n, r) => n + (r.cost ?? 0), 0) - expected.totalCost) > 0.00001
  )
    throw new SourceError(`Could not reconcile ccusage ${scope} costs.`)
}
function normalize(row: z.infer<typeof agent>) {
  const items = row.modelBreakdowns.map((m): Usage => {
    const input = m.inputTokens,
      output = m.outputTokens,
      read = m.cacheReadTokens,
      write = m.cacheCreationTokens
    const tokens =
      row.modelBreakdowns.length === 1
        ? row.totalTokens
        : (m.totalTokens ?? input + output + read + write)
    let cost = row.modelBreakdowns.length === 1 ? (row.totalCost ?? m.cost) : m.cost
    cost = cost ?? m.storedCost ?? null
    if (m.missingPricing && !cost) cost = null
    const price =
      cost === null
        ? 'unknown'
        : m.missingPricing
          ? 'partial'
          : m.storedCost === cost
            ? 'stored'
            : 'estimate'
    return {
      agent: row.agent,
      model: safeName(m.modelName),
      input,
      output,
      read,
      write,
      tokens,
      cost,
      price,
    }
  })
  // Unified multi-model reports can omit model totals even when totalTokens
  // includes tokens outside the four categories. Never prorate these or charge twice.
  const difference = row.totalTokens - items.reduce((sum, item) => sum + item.tokens, 0)
  if (difference > 0 && row.modelBreakdowns.some((m) => m.totalTokens === undefined)) {
    items.push({
      agent: row.agent,
      model: 'Unattributed',
      input: 0,
      output: 0,
      read: 0,
      write: 0,
      tokens: difference,
      cost: null,
      price: row.totalCost == null ? 'unknown' : 'included',
    })
  }
  validateTotals(items, row, 'model')
  return items
}
export function parseReport(raw: unknown, meta = new Map<string, Meta>()): Snapshot {
  const report = contract.parse(raw)
  const daily = report.daily.flatMap((row) => {
    const entries = row.agents.flatMap(normalize)
    validateTotals(entries, row, 'agent')
    return entries.map((r) => ({ ...r, day: row.period }))
  })
  validateTotals(daily, report.totals, 'daily')
  const sessions = report.session.flatMap((row) => {
    const label = row.period.replaceAll('\\', '/')
    const key = row.agent + ':' + label
    const info = meta.get(key)
    const last = row.metadata?.lastActivity ?? null
    return normalize(row).map((r) => ({
      ...r,
      id: row.agent + '-' + hash(key),
      last,
      dates: info?.dates ?? [],
      project: info?.project ?? 'unknown',
      name: info?.name ?? 'Unknown project',
    }))
  })
  return { daily, sessions, sources: [...new Set(daily.map((r) => agentName(r.agent)))] }
}
export function binary(target = process.platform + '-' + process.arch) {
  try {
    const req = createRequire(import.meta.url)
    const manifest = req.resolve('ccusage/package.json')
    const native = createRequire(manifest)
    const pkg = '@ccusage/ccusage-' + target
    if (
      native(manifest).optionalDependencies[pkg] !== '20.1.3' ||
      native(pkg + '/package.json').version !== '20.1.3'
    )
      throw new Error()
    return native.resolve(pkg + '/bin/ccusage' + (target.startsWith('win32-') ? '.exe' : ''))
  } catch {
    throw new SourceError(
      'Unsupported or missing ccusage binary. Reinstall with optional dependencies enabled.',
    )
  }
}
export async function report(
  signal: AbortSignal,
  meta: Map<string, Meta>,
  env = process.env,
  since?: string,
) {
  let exe = binary()
  const cwd = await mkdtemp(path.join(tmpdir(), 'aiusage-'))
  const config = path.join(cwd, 'config.json')
  const copy = path.join(cwd, 'ccusage')
  const empty = path.join(cwd, 'projects')
  try {
    await writeFile(config, '{}')
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      DO_NOT_TRACK: '1',
      CCUSAGE_TELEMETRY: '0',
      CCUSAGE_TELEMETRY_DISABLED: '1',
    }
    if (env.CLAUDE_CONFIG_DIR === '') {
      await mkdir(empty)
      childEnv.CLAUDE_CONFIG_DIR = empty
    }
    // Some package managers strip executable bits. Keep the installation read-only.
    if (process.platform !== 'win32') {
      try {
        await access(exe, constants.X_OK)
      } catch {
        await copyFile(exe, copy)
        await chmod(copy, 0o700)
        exe = copy
      }
    }
    const { stdout } = await promisify(execFile)(
      exe,
      [
        'daily',
        '--sections',
        'daily,session',
        '--by-agent',
        '--json',
        '--offline',
        '--timezone',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        '--config',
        config,
        ...(since ? ['--since', since] : []),
      ],
      {
        cwd,
        env: childEnv,
        signal,
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 128 * 1024 * 1024,
        encoding: 'utf8',
      },
    )
    try {
      return parseReport(JSON.parse(stdout), meta)
    } catch (e) {
      if (e instanceof SourceError) throw e
      if (e instanceof z.ZodError) {
        // The schema has only fixed field names and array indices. Never expose values.
        const field = e.issues[0]?.path.filter((key) => typeof key === 'string').join('.')
        throw new SourceError('Could not validate ccusage field ' + (field || 'report') + '.')
      }
      throw new SourceError('Could not parse the ccusage JSON report.')
    }
  } catch (e) {
    if (e instanceof SourceError) throw e
    throw new SourceError(
      'ccusage could not read the sources or timed out. Check directory permissions and configuration.',
    )
  } finally {
    await rm(config, { force: true })
    if (exe === copy) await rm(copy, { force: true })
    if (env.CLAUDE_CONFIG_DIR === '') await rmdir(empty)
    await rmdir(cwd)
  }
}
