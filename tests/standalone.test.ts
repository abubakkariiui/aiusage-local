import { expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync, appendFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Engine } from '../src/engine.js'
import { fixture } from './fixture.mjs'
import { parseEvent, type Cursor } from '../src/usage.js'
import { Scanner } from '../src/sources.js'
import { report } from '../src/adapter.js'
import { overview, summarize } from '../src/analytics.js'
import { estimate } from '../src/pricing.js'
const temp = () => mkdtempSync(join(tmpdir(), 'usage-index-'))
afterEach(() => vi.unstubAllEnvs())

it('withholds a legacy report until the multi-day Codex session has dated costs', async () => {
  const f = fixture(temp())
  for (const [k, v] of Object.entries(f.env))
    if (v !== undefined && process.env[k] !== v) vi.stubEnv(k, v)
  const model = 'gpt-6.3-astra'
  const days = ['2026-12-18', '2026-12-19']
  const records = days.map((day) => ({
    type: 'token_usage_record',
    timestamp: new Date(day + 'T12:00:00').toISOString(),
    payload: {
      model, response_id: day,
      usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 100 },
    },
  }))
  writeFileSync(f.codex, records.map((r) => JSON.stringify(r)).join('\n') + '\n')
  const legacy = new Engine(false)
  const usage = {
    model, agent: 'codex', tokens: 1100, input: 800, read: 200, write: 0, output: 100,
    cost: null, price: 'unknown',
  }
  legacy.store.save({
    synced: records[0].timestamp,
    snapshot: { sources: ['Codex'], sessions: [], daily: days.map((day) => ({ ...usage, day })) },
  })
  await legacy.close()
  const engine = new Engine(false)
  try {
    const refresh = engine.refresh()
    const during = engine.scope
    await refresh
    expect(during.daily).toHaveLength(0)
    expect(engine.status.error).toBe('')
    const filter = { from: days[1], to: days[1], model }
    const data = await engine.forRange(filter)
    const { current } = overview(data, filter)
    expect(current).toMatchObject({ sessions: 1, tokens: 1100, estimates: 1 })
    // Per million tokens: 800 uncached at $8, 200 cached at $0.40 and 100 output at $40.
    expect(current.cost).toBeCloseTo(0.01048, 6)
    expect(data.sessions.find((s) => s.model === model)?.cost).toBeCloseTo(0.01048, 6)
  } finally {
    await engine.close()
  }
})

it('persists checkpoints, handles appends, rewrites, pricing changes and clearing the index', async () => {
  const f = fixture(temp())
  for (const [k, v] of Object.entries(f.env))
    if (v !== undefined && process.env[k] !== v) vi.stubEnv(k, v)
  const first = new Engine(false)
  try {
    await first.refresh()
    expect(first.status.error).toBe('')
    const index = first.store.db.prepare('SELECT * FROM file_index').all()
    expect(index).toHaveLength(2)
    expect(JSON.stringify(index)).not.toMatch(/secret|rollout|private|Users/)
  } finally {
    await first.close()
  }
  f.add('2', '2026-10-22')
  const second = new Engine(false)
  try {
    await second.refresh()
    expect(second.status.error).toBe('')
    expect(summarize(second.data.daily).tokens).toBe(4300)
    const selected = await second.forRange({ from: '2026-10-22', to: '2026-10-22' })
    expect(selected.sessions.find((s) => s.agent === 'claude')?.tokens).toBe(1600)
    writeFileSync(
      second.store.pricingFile,
      JSON.stringify([{ model: 'gpt-5', rates: [0, 0, 0, 0] }]),
    )
    await second.refresh()
    expect(second.data.daily.find((r) => r.agent === 'codex')?.cost).toBe(0)
    const row = JSON.parse(readFileSync(f.claude, 'utf8').split('\n')[0])
    row.message.usage.output_tokens = 501
    row.message.content = 'private'.repeat(5000)
    writeFileSync(f.claude, JSON.stringify(row) + '\n')
    await second.refresh()
    expect(summarize(second.data.daily).tokens).toBe(3001)
    second.clear()
    expect([...second.store.range('0000', '9999')]).toEqual([])
    expect(second.store.db.prepare('SELECT * FROM file_index').all()).toEqual([])
  } finally {
    await second.close()
  }
})

it('uses per-response Codex usage once and ignores repeated cumulative snapshots', async () => {
  const f = fixture(temp())
  const time = '2026-10-21T09:10:00Z'
  const u = { input_tokens: 240, output_tokens: 10, cached_input_tokens: 200, total_tokens: 250 }
  const record = {
    type: 'token_usage_record',
    timestamp: time,
    payload: { usage: u, model: 'gpt-5', response_id: 'one' },
  }
  const duplicate = {
    type: 'event_msg',
    timestamp: time,
    payload: { type: 'token_count', info: { last_token_usage: u } },
  }
  appendFileSync(f.codex, [record, record, duplicate].map((r) => JSON.stringify(r)).join('\n'))
  const signal = new AbortController().signal
  const counts: number[] = []
  const scan = await new Scanner().scan(signal, f.env, ({ checked, total }) => {
    expect(checked).toBeLessThanOrEqual(total)
    counts.push(checked)
  })
  expect(counts).toEqual([0, 1, 2, 2])
  const result = report(signal, scan.meta)
  expect(result.sessions.find((s) => s.agent === 'codex')).toMatchObject({
    tokens: 1350,
    input: 840,
    read: 400,
  })
  const state: Cursor = { model: 'gpt-5' }
  const cumulative = (n: number) =>
    parseEvent(
      {
        timestamp: time,
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: n, total_tokens: n } },
        },
      },
      state,
    )
  expect(cumulative(100)?.tokens).toBe(100)
  expect(cumulative(100)).toBeUndefined()
  expect(cumulative(120)?.tokens).toBe(20)
})

it('reads Gemini chat usage without counting cached prompts twice', async () => {
  const f = fixture(temp())
  const folder = join(f.env.HOME, '.gemini', 'tmp', 'demo', 'chats')
  mkdirSync(folder, { recursive: true })
  const msg = {
    id: 'msg',
    type: 'gemini',
    model: 'gemini-3-flash-preview',
    timestamp: '2026-10-21T09:15:00Z',
    tokens: { input: 100, cached: 40, output: 20, thoughts: 5, total: 125 },
  }
  writeFileSync(
    join(folder, 'session-1.json'),
    JSON.stringify({ sessionId: 'one', messages: [msg, msg] }),
  )
  const signal = new AbortController().signal
  const d = report(signal, (await new Scanner().scan(signal, f.env)).meta)
  expect(d.sessions.find((r) => r.agent === 'gemini')).toMatchObject({
    input: 60,
    read: 40,
    output: 25,
    tokens: 125,
  })
})

it('uses per-request context and service tiers and honors historical rate overrides', () => {
  const counts = {
    model: 'gpt-6.3-astra',
    input: 100000,
    output: 10000,
    read: 200000,
    write: 0,
    fast: true,
  }
  expect(estimate(counts, '2026-12-18', [])).toBeCloseTo(4.72)
  expect(
    estimate(counts, '2026-12-18', [
      { model: counts.model, from: '2026-12-01', rates: [1, 1, 1, 1] },
    ]),
  ).toBeCloseTo(0.31)
  expect(estimate({ ...counts, model: 'unknown' }, '2026-12-18', [])).toBeNull()
})
