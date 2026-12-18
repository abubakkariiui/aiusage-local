import { Scanner } from '../src/sources.js'
import { events, aggregate, identities } from '../src/adapter.js'
import { binary, parseReport } from '../tests/reference.js'
import { execFileSync } from 'node:child_process'
import { summarize } from '../src/analytics.js'
// Local development check only. No reference binary is distributed.
const scanner = new Scanner()
const scan = await scanner.scan(new AbortController().signal)

const original = parseReport(
  JSON.parse(
    execFileSync(
      binary(),
      [
        'daily',
        '--sections',
        'daily,session',
        '--by-agent',
        '--timezone',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        '--json',
        '--offline',
      ],
      { env: scan.env, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 },
    ),
  ),
)
const entries = [...events(scan.meta)]
const current = aggregate(entries, identities(scan.meta))
const referenceIds = new Set(original.sessions.map((s) => s.id))
const now = aggregate(
  entries.filter((r) => referenceIds.has(r.id)),
  identities(scan.meta),
)
console.log(
  'Sessions from reference, matched, total',
  referenceIds.size,
  new Set(now.sessions.map((s) => s.id)).size,
  new Set(current.sessions.map((s) => s.id)).size,
)
for (const a of new Set([...original.daily, ...now.daily].map((x) => x.agent))) {
  const old = original.daily.filter((r) => r.agent === a),
    updated = now.daily.filter((r) => r.agent === a)
  console.log(a, summarize(old).tokens, summarize(updated).tokens)
  for (const model of new Set([...old, ...updated].map((r) => r.model))) {
    const x = summarize(old.filter((r) => r.model === model)),
      y = summarize(updated.filter((r) => r.model === model))
    if (x.tokens !== y.tokens || Math.abs((x.cost ?? 0) - (y.cost ?? 0)) > 0.001)
      console.log(model, y.tokens - x.tokens, x.cost?.toFixed(4), y.cost?.toFixed(4))
  }
}
console.log(
  'extra by agent',
  current.sessions
    .filter((r) => !referenceIds.has(r.id) && r.agent !== 'copilot')
    .map((r) => [r.agent, r.model, r.tokens]),
)
console.log('extra agents', [
  ...new Set(current.sessions.filter((r) => !referenceIds.has(r.id)).map((r) => r.agent)),
])

for (const r of original.sessions) {
  const s = now.sessions.find((t) => t.id === r.id && t.model === r.model)
  if (s && Math.abs(s.tokens - r.tokens) > 0)
    console.log('difference', r.id, r.last, s.last, r.tokens, s.tokens, [
      r.input - s.input,
      r.output - s.output,
      r.read - s.read,
      r.write - s.write,
    ])
}
