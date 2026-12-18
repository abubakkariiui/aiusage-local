import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Counts } from './usage.js'

// USD per million uncached input, output, cached input, cache writes.
// Baseline checked against offline reference fixtures. Dated overrides are optional.
type Rate = [number, number, number, number]
const rates: Record<string, Rate> = {
  'claude-sonnet-4': [3, 15, 0.3, 3.75],
  'claude-sonnet-4-5': [3, 15, 0.3, 3.75],
  'claude-sonnet-4-6': [3, 15, 0.3, 3.75],
  'claude-haiku-4-5': [1, 5, 0.1, 1.25],
  'claude-opus-4': [15, 75, 1.5, 18.75],
  'claude-opus-4-1': [15, 75, 1.5, 18.75],
  'claude-opus-4-5': [5, 25, 0.5, 6.25],
  'claude-opus-4-6': [5, 25, 0.5, 6.25],
  'claude-opus-4-7': [5, 25, 0.5, 6.25],
  'claude-opus-4-8': [5, 25, 0.5, 6.25],
  'claude-sonnet-5': [2, 10, 0.2, 2.5],
  'claude-fable-5': [10, 50, 1, 12.5],
  'claude-opus-5': [5, 25, 0.5, 6.25],
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
  'claude-fable-5-2': [8, 40, 0.2, 10],
  'claude-mythos-5-2': [8, 40, 0.2, 10],
  'gpt-5': [1.25, 10, 0.125, 1.25],
  'gpt-5-codex': [1.25, 10, 0.125, 1.25],
  'gpt-5.1': [1.25, 10, 0.125, 1.25],
  'gpt-5.1-codex': [1.25, 10, 0.125, 1.25],
  'gpt-5.2': [1.75, 14, 0.175, 1.75],
  'gpt-5.2-codex': [1.75, 14, 0.175, 1.75],
  'gpt-5.3-codex': [1.75, 14, 0.175, 1.75],
  'gpt-5.4': [2.5, 15, 0.25, 2.5],
  'gpt-5.4-mini': [0.75, 4.5, 0.075, 0.75],
  'gpt-5.5': [5, 30, 0.5, 5],
  'gpt-5.6-luna': [0.2, 1.2, 0.02, 0.25],
  'gpt-5.6-terra': [2, 12, 0.2, 2.5],
  'gpt-6-luna': [0.1, 0.5, 0.01, 0.125],
  'gpt-6-astra': [10, 50, 1, 12.5],
  'gpt-6.1-sol': [2, 10, 0.1, 2.5],
  'gpt-6.1-terra': [1, 5, 0.05, 1.25],
  'gpt-6.2-astra': [8, 40, 0.4, 10],
  'gpt-6.2-sol': [2, 10, 0.1, 2.5],
  'gpt-6.3-astra': [8, 40, 0.4, 10],
  'mai-code-1.1-flash': [0.2, 1.2, 0.02, 0.25],
  'mai-code-2-flash': [0.05, 0.25, 0.005, 0.0625],
  'gemini-3-flash-preview': [0.5, 3, 0.05, 0.5],
  'grok-code-fast-1': [0.2, 1.5, 0.02, 0.2],
}
const usd = z.number().nonnegative()
const overrides = z.array(
  z.object({
    model: z.string().min(1),
    from: z.iso.date().optional(),
    tier: z.enum(['standard', 'fast']).optional(),
    rates: z.tuple([usd, usd, usd, usd]),
  }),
)
export type Prices = z.infer<typeof overrides>
export function prices(file: string): Prices {
  try {
    return overrides
      .parse(JSON.parse(readFileSync(file, 'utf8')))
      .sort((a, b) => (b.from ?? '').localeCompare(a.from ?? ''))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('Invalid pricing.json. Check model names, dates and four non-negative rates.')
  }
}
export function estimate(row: Counts, day: string, custom: Prices) {
  const model = row.model
    .replace(/-\d{4}-?\d{2}-?\d{2}$/, '')
    .replace(/^claude-.+$/, (s) => s.replaceAll('.', '-'))
  const override = custom.find(
    (r) =>
      (r.model === row.model || r.model === model) &&
      (!r.from || r.from <= day) &&
      (!r.tier || r.tier === (row.fast ? 'fast' : 'standard')),
  )
  const rate = override?.rates ?? (Object.hasOwn(rates, model) ? rates[model] : undefined)
  if (!rate) return null
  const [input, output, read, write] = rate
  const fast =
    !override &&
    row.fast &&
    [
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6.1-terra',
      'gpt-6-luna',
      'gpt-5.6-luna',
    ].includes(model)
      ? 2
      : 1
  const long =
    !override &&
    /^gpt-6\.(?:2-(?:astra|sol)|3-astra|1-terra)$/.test(model) &&
    row.input + row.read + row.write > 272000
  const premium =
    !override && model.startsWith('claude-') ? (row.hour ?? 0) * (input * 2 - write) : 0
  return (
    (fast *
      ((row.input * input + row.read * read + row.write * write + premium) * (long ? 2 : 1) +
        row.output * output * (long ? 1.5 : 1))) /
    1e6
  )
}
