import type { ChatUsage } from '../src/vscode-chat.js'
import { z } from 'zod'
import { createRequire } from 'node:module'
import { hash, safeName } from '../src/identity.js'
import { type Client, type Snapshot, type Usage, agentName } from '../src/shared.js'

export type ModelEvidence = {
  day: string
  model: string
  input: number
  output: number
  read: number
  write: number
  reasoning: number
  free: boolean
}
export type Meta = {
  dates: string[]
  project: string
  name: string
  clients?: Client[]
  evidence?: ModelEvidence[]
  chat?: ChatUsage[]
}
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
  tierBreakdowns: z.unknown().optional(),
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
// OpenAI Standard and Fast short-context USD per million tokens, 2026-12-18.
// https://developers.openai.com/api/docs/pricing
// ccusage aggregates requests, so never use a session/day total as a context length.
const astraTiers = z.array(z.object({ ...metrics, tier: z.enum(['standard', 'fast']) })).min(1)
function astraEstimate(model: z.infer<typeof breakdown>) {
  if (model.modelName !== 'gpt-6.3-astra' || !model.missingPricing || model.cacheCreationTokens)
    return
  const tiers = astraTiers.safeParse(model.tierBreakdowns)
  if (!tiers.success) return
  for (const key of Object.keys(metrics) as (keyof typeof metrics)[]) {
    if (tiers.data.reduce((sum, t) => sum + t[key], 0) !== model[key]) return
  }
  return tiers.data.reduce((sum, t) => {
    const rate = t.tier === 'fast' ? 2 : 1
    return sum + (rate * (8 * t.inputTokens + 40 * t.outputTokens + 0.4 * t.cacheReadTokens)) / 1e6
  }, 0)
}

// Reconcile native totals before adding estimates absent from those totals.
type NativeUsage = Usage & { fallback?: number }
function priced<T extends NativeUsage>({ fallback, ...row }: T) {
  if (fallback !== undefined) {
    row.cost = fallback
    row.price = 'estimate'
  }
  return row
}
// Accept OpenCode details only when all four token categories and the total reconcile.
function openCodeDetails(row: z.infer<typeof agent>, evidence: ModelEvidence[]) {
  if (row.agent !== 'opencode' || !evidence.length) return
  const models = new Map<string, ModelEvidence>()
  for (const entry of evidence) {
    const sum = models.get(entry.model)
    if (!sum) models.set(entry.model, { ...entry })
    else {
      sum.input += entry.input
      sum.output += entry.output
      sum.read += entry.read
      sum.write += entry.write
      sum.reasoning += entry.reasoning
      sum.free &&= entry.free
    }
  }
  let total = 0
  if (models.size !== row.modelBreakdowns.length) return
  for (const m of row.modelBreakdowns) {
    const match = models.get(m.modelName)
    if (
      !match ||
      match.input !== m.inputTokens ||
      match.output !== m.outputTokens ||
      match.read !== m.cacheReadTokens ||
      match.write !== m.cacheCreationTokens
    )
      return
    const tokens = match.input + match.output + match.read + match.write + match.reasoning
    if (m.totalTokens != null && m.totalTokens !== tokens) return
    total += tokens
  }
  if (total === row.totalTokens) return models
}

function normalize(row: z.infer<typeof agent>, evidence: ModelEvidence[] = []) {
  const details = openCodeDetails(row, evidence)
  const items = row.modelBreakdowns.map((m): NativeUsage => {
    const input = m.inputTokens,
      output = m.outputTokens + (details?.get(m.modelName)?.reasoning ?? 0),
      read = m.cacheReadTokens,
      write = m.cacheCreationTokens
    const tokens =
      row.modelBreakdowns.length === 1
        ? row.totalTokens
        : (m.totalTokens ?? input + output + read + write)
    let cost = row.modelBreakdowns.length === 1 ? (row.totalCost ?? m.cost) : m.cost
    cost = cost ?? m.storedCost ?? null
    if (m.missingPricing && !cost) cost = null
    const free = cost === null && details?.get(m.modelName)?.free
    if (free) cost = 0
    const price = free
      ? 'stored'
      : cost === null
        ? 'unknown'
        : m.missingPricing
          ? 'partial'
          : m.storedCost === cost
            ? 'stored'
            : 'estimate'
    return {
      agent: row.agent,
      model: safeName(m.modelName.replace(/^Ollama \(Deprecated\)\//, '')),
      fallback:
        row.agent === 'codex' && cost === null && m.storedCost == null
          ? astraEstimate(m)
          : undefined,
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
  const evidence = Object.groupBy(
    [...meta.values()].flatMap((m) => m.evidence ?? []),
    (e) => e.day,
  )
  const days = new Set(report.daily.map((r) => r.period))
  const daily = report.daily.flatMap((row) => {
    const entries = row.agents.flatMap((a) => normalize(a, evidence[row.period]))
    validateTotals(entries, row, 'agent')
    return entries.map((r) => ({ ...r, day: row.period }))
  })
  validateTotals(daily, report.totals, 'daily')
  const sessions = report.session.flatMap((row) => {
    const label = row.period.replaceAll('\\', '/')
    const key = row.agent + ':' + label
    const info = meta.get(key)
    const last = row.metadata?.lastActivity ?? null
    return normalize(
      row,
      info?.evidence?.filter((e) => days.has(e.day)),
    ).map((r) => ({
      ...priced(r),
      id: row.agent + '-' + hash(key),
      last,
      clients: info?.clients,
      dates: info?.dates ?? [],
      project: info?.project ?? 'unknown',
      name: info?.name ?? 'Unknown project',
    }))
  })
  return {
    daily: daily.map(priced),
    sessions,
    sources: [...new Set(daily.map((r) => agentName(r.agent)))],
  }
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
