import { it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { report } from '../src/adapter.js'
import { binary, parseReport } from './reference.js'
import { Scanner } from '../src/sources.js'
import { dayKey, shift, span, periodStarts } from '../src/shared.js'
import { overview, rank, summarize, csv, slice } from '../src/analytics.js'
import { demo } from '../src/demo.js'
import { Store } from '../src/database.js'
import { serve } from '../src/server.js'
import { Engine } from '../src/engine.js'
import { fixture, isolated } from './fixture.mjs'
import { vi } from 'vitest'
const temp = () => mkdtempSync(path.join(tmpdir(), 'aiusage tests Ω '))
const command = (env: NodeJS.ProcessEnv, ...args: string[]) =>
  JSON.parse(
    execFileSync(binary(), [...args, '--json', '--offline'], { env, cwd: env.HOME, encoding: 'utf8' }),
  )
afterEach(() => vi.unstubAllEnvs())
it('preserves native totals when multiple models omit part of the reported token count', async () => {
  const f = fixture(temp())
  f.addCodexGap()
  const raw = command(f.env, 'daily', '--by-agent', '--sections', 'daily,session')
  const signal = new AbortController().signal
  const scan = await new Scanner().scan(signal, f.env)
  const data = await report(signal, scan.meta, scan.env)
  expect(raw.totals.totalTokens).toBe(3850)
  const result = overview(data, { from: '2026-10-21', to: '2026-10-21' })
  expect(result.current).toMatchObject({
    tokens: raw.totals.totalTokens,
    unattributedTokens: 50,
    partial: false,
    sessions: 3,
    estimates: 2,
    stored: 1,
  })
  expect(result.current.cost).toBeCloseTo(raw.totals.totalCost, 12)
  expect(result.models.reduce((n, m) => n + m.tokens, 0)).toBe(3850)
  expect(result.agents.find((a) => a.key === 'codex')?.tokens).toBe(2250)
  expect(summarize(data.sessions).tokens).toBe(3850)
  expect(data.sessions.find((s) => s.model === 'gpt-5.1')?.tokens).toBe(1150)
  expect(data.daily.find((r) => r.model === 'Unattributed')).toMatchObject({
    tokens: 50,
    cost: null,
    price: 'included',
    input: 0,
    read: 0,
    output: 0,
    write: 0,
  })
  const codex = raw.daily[0].agents.find((a: { agent: string }) => a.agent === 'codex')
  codex.modelBreakdowns[0].cost += 1
  expect(() => parseReport(raw)).toThrow(/model costs/)
  codex.modelBreakdowns[0].totalTokens = 3000
  expect(() => parseReport(raw)).toThrow(/model token totals/)
})
it('runs the three reference commands and validates the combined contract', async () => {
  const f = fixture(temp())
  const raw = command(f.env, 'daily', '--by-agent')
  const multiple = command(f.env, 'daily', '--sections', 'daily,monthly,session')
  const sessions = command(f.env, 'session')
  expect(sessions.session).toEqual(multiple.session)
  const combined = command(f.env, 'daily', '--by-agent', '--sections', 'daily,session')
  expect(combined.daily).toEqual(raw.daily)
  expect(combined.session).toEqual(sessions.session)
  const signal = new AbortController().signal
  const scan = await new Scanner().scan(signal, f.env)
  const data = await report(signal, scan.meta, scan.env)
  expect(summarize(data.daily)).toMatchObject({ tokens: 2700, cost: 0.027025, stored: 1, estimates: 1 })
  expect(summarize(data.sessions).tokens).toBe(2700)
  expect(rank(data, 'agents').map((r) => r.tokens)).toEqual([1600, 1100])
  expect(rank(data, 'models').map((r) => r.tokens)).toEqual([1600, 1100])
  expect(rank(data, 'projects')).toHaveLength(1)
  expect(JSON.stringify(data)).not.toMatch(/secret|Users|rollout|session-a|0199abcf|test\.jsonl/)
  expect(() => parseReport(multiple)).toThrow()
  expect(() => parseReport({ ...combined, session: undefined })).toThrow()
  combined.totals.totalTokens++
  expect(() => parseReport(combined)).toThrow()
  delete combined.daily[0].agents[0].modelBreakdowns[0].inputTokens
  expect(() => parseReport(combined)).toThrow()
})
it('handles zero usage, missing binary, missing pricing and partial totals', () => {
  const env = isolated(temp())
  mkdirSync(path.join(env.CLAUDE_CONFIG_DIR, 'projects'), { recursive: true })
  const empty = parseReport(command(env, 'daily', '--by-agent', '--sections', 'daily,session'))
  expect(empty.daily).toEqual([])
  expect(overview(empty, { from: '2026-12-01', to: '2026-12-05' }).series).toHaveLength(5)
  expect(() => binary('linux-unavailable')).toThrow(/missing/)
  const f = fixture(temp())
  const row = JSON.parse(readFileSync(f.claude, 'utf8'))
  delete row.costUSD
  row.message.model = 'unknown-123'
  writeFileSync(f.claude, JSON.stringify(row) + '\n')
  const data = parseReport(command(f.env, 'daily', '--sections', 'daily,session', '--by-agent'))
  expect(summarize(data.daily)).toMatchObject({ partial: true, cost: 0.002025 })
  expect(summarize(data.daily.filter((r) => r.agent === 'claude')).cost).toBeNull()
  expect(overview(data, { from: '2026-10-21', to: '2026-10-21' }).insights).toEqual([])
})
it('keeps Unicode separators inside a JSONL record and counts malformed lines', async () => {
  const f = fixture(temp())
  const row = JSON.parse(readFileSync(f.claude, 'utf8'))
  row.message.content[0].text = 'a\u2028b\u2029c'
  writeFileSync(f.claude, JSON.stringify(row) + '\r\n{')
  const scan = await new Scanner().scan(new AbortController().signal, f.env)
  expect(scan.skipped).toBe(1)
  expect(scan.meta.get('claude:test')?.name).toBe('atlas')
})
it('joins Windows cwd variants and estimates missing Astra Fast costs after reconciliation', async () => {
  const f = fixture(temp())
  const rows = readFileSync(f.codex, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  rows[0].payload.cwd = 'c:\\Users\\secret\\Atlas'
  rows[1].payload.cwd = 'C:/Users/secret/Atlas/'
  writeFileSync(f.codex, rows.map((row) => JSON.stringify(row)).join('\n'))
  const scan = await new Scanner().scan(new AbortController().signal, f.env)
  const raw = command(f.env, 'daily', '--sections', 'daily,session', '--by-agent')
  const session = raw.session.find((r: { agent: string }) => r.agent === 'codex')
  const daily = raw.daily[0].agents.find((r: { agent: string }) => r.agent === 'codex')
  for (const row of [session, daily]) {
    row.totalCost = 0
    const m = row.modelBreakdowns[0]
    m.modelName = 'gpt-6.3-astra'
    m.cost = 0
    m.missingPricing = true
    m.tierBreakdowns = [
      {
        tier: 'fast',
        inputTokens: 800,
        outputTokens: 100,
        cacheReadTokens: 200,
        cacheCreationTokens: 0,
      },
    ]
  }
  raw.daily[0].totalCost = raw.totals.totalCost = 0.025
  const data = parseReport(raw, scan.meta)
  expect(data.sessions.find((r) => r.agent === 'codex')).toMatchObject({
    name: 'Atlas',
    tokens: 1100,
    price: 'estimate',
    cost: 0.02096,
  })
  expect(summarize(data.daily).cost).toBeCloseTo(0.04596, 10)
  session.modelBreakdowns[0].tierBreakdowns[0].inputTokens--
  expect(parseReport(raw).sessions.find((r) => r.agent === 'codex')?.cost).toBeNull()
  session.totalCost = 1
  expect(parseReport(raw).sessions.find((r) => r.agent === 'codex')?.cost).toBe(1)
})
it('does not allocate multi-day sessions to the last day', async () => {
  const f = fixture(temp())
  f.add('2', '2026-10-22')
  const controller = new AbortController()
  const scan = await new Scanner().scan(controller.signal, f.env)
  const data = await report(controller.signal, scan.meta, scan.env)
  const single = slice(data, { from: '2026-10-22', to: '2026-10-22' })
  expect(single.sessions).toHaveLength(0)
  expect(single.limited).toBe(1)
  expect(summarize(single.daily).tokens).toBe(1600)
  expect(summarize(slice(data, { from: '2026-10-21', to: '2026-10-22' }).sessions).tokens).toBe(4300)
})
it('lists active multi-day sessions with only the selected local dates and usage', async () => {
  const f = fixture(temp())
  f.add('2', '2026-10-22')
  f.add('3', '2026-10-23')
  for (const [key, value] of Object.entries(f.env))
    if (value !== undefined && process.env[key] !== value) vi.stubEnv(key, value)
  const engine = new Engine(false)
  const server = await serve(engine, 0)
  try {
    await engine.refresh()
    const url = server.url + '/api/'
    const query = '?from=2026-10-22&to=2026-10-22&agent=claude'
    const [sessions, projects, overview] = await Promise.all(
      ['sessions', 'projects', 'overview'].map(async route => (await fetch(url + route + query)).json()),
    )
    expect(sessions.count).toBe(1)
    expect(sessions.overlap).toEqual([])
    expect(sessions.items[0]).toMatchObject({
      dates: ['2026-10-22'],
      tokens: 1600,
      cost: 0.025,
      last: expect.stringContaining('2026-10-22'),
      fullSession: { tokens: 4800, dates: ['2026-10-21', '2026-10-22', '2026-10-23'] },
    })
    expect(projects.items[0]).toMatchObject({ sessions: 1, tokens: 1600 })
    expect(overview.current).toMatchObject({ sessions: 1, tokens: 1600 })
    const csv = await (await fetch(url + 'exports' + query + '&group=sessions')).text()
    expect(csv).toContain('"1600"')
    const all = await (await fetch(url + 'sessions?range=all&agent=claude')).json()
    expect(all.items[0].tokens).toBe(4800)
    expect(all.items[0].fullSession).toBeUndefined()
  } finally {
    await server.close()
  }
})
it('commits atomically, coalesces imports, keeps good data after malformed input and persists settings', async () => {
  const f = fixture(temp(), dayKey())
  for (const [key, v] of Object.entries(f.env))
    if (v !== undefined && process.env[key] !== v) vi.stubEnv(key, v)
  const e = new Engine(false)
  try {
    await Promise.all([e.refresh(), e.refresh(), e.refresh()])
    expect(e.status.error).toBe('')
    expect(e.status.delta).toBe(0)
    expect(summarize(e.data.daily).tokens).toBe(2700)
    expect(() => new Store(false)).toThrow(/busy/)
    e.limits({ daily: 0.01, weekly: 0, monthly: 0, subscription: 20 })
    expect(e.status.alerts).toEqual(['daily'])
    e.preferences({ ...e.store.prefs, theme: 'light', watch: false })
    await e.refresh()
    expect(e.status.alerts).toEqual([])
    appendFileSync(f.claude, '{')
    await e.refresh()
    expect(e.status.error).toBe('')
    expect(e.status.warning).toMatch(/Skipped 1 malformed/)
    expect(summarize(e.data.daily).tokens).toBe(2700)
    const synced = e.status.synced
    writeFileSync(f.claude, '{')
    writeFileSync(f.codex, '{')
    await e.refresh()
    expect(e.status.error).toMatch(/Keeping the previous report/)
    expect(e.status.synced).toBe(synced)
    expect(summarize(e.data.daily).tokens).toBe(2700)
  } finally {
    await e.close()
  }
  const again = new Engine(false)
  try {
    expect(again.store.prefs.theme).toBe('light')
    expect(again.store.limits.daily).toBe(0.01)
    expect(summarize(again.data.daily).tokens).toBe(2700)
    again.clear()
    expect(again.data.daily).toEqual([])
    expect(readFileSync(f.claude, 'utf8')).toBe('{')
  } finally {
    await again.close()
  }
})
it('continues past malformed lines on first sync and restores coverage after repair', async () => {
  const f = fixture(temp(), dayKey())
  for (const [key, v] of Object.entries(f.env))
    if (v !== undefined && process.env[key] !== v) vi.stubEnv(key, v)
  const goodClaude = readFileSync(f.claude, 'utf8')
  const goodCodex = readFileSync(f.codex, 'utf8')
  writeFileSync(f.claude, 'secret-broken-input\r\n' + goodClaude)
  appendFileSync(f.codex, '{"unfinished":')
  const engine = new Engine(false)
  try {
    await engine.refresh()
    expect(engine.status.error).toBe('')
    expect(engine.status.warning).toMatch(/Skipped 2 malformed/)
    expect(summarize(engine.data.daily).tokens).toBe(2700)
    expect(rank(engine.data, 'projects')[0].sessions).toBe(2)
    expect(JSON.stringify([engine.status, engine.data])).not.toContain('secret-broken-input')
    f.add('2')
    await engine.refresh(false)
    expect(engine.status.warning).toMatch(/Skipped 2 malformed/)
    expect(summarize(engine.data.daily).tokens).toBe(4300)
    writeFileSync(f.claude, goodClaude)
    f.add('2')
    writeFileSync(f.codex, goodCodex)
    await engine.refresh(false)
    expect(engine.status.warning).toBe('')
    expect(engine.status.error).toBe('')
    expect(summarize(engine.data.daily).tokens).toBe(4300)
  } finally {
    await engine.close()
  }
})
it('covers calendar boundaries, safe CSV and demo reconciliation', () => {
  vi.stubEnv('TZ', 'America/New_York')
  expect(span('2026-03-07', '2026-03-09')).toBe(3)
  expect(shift('2026-11-01', 1)).toBe('2026-11-02')
  expect(periodStarts('2026-01-01').weekly).toBe('2025-12-29')
  expect(csv([{ label: ' =CMD("x")' }])).toContain("' =CMD")
  const data = demo('2026-12-15')
  const stats = overview(data, { from: '2026-11-16', to: '2026-12-15' })
  expect(stats.current.tokens).toBe(stats.agents.reduce((n, r) => n + r.tokens, 0))
  expect(stats.current.cost).toBeCloseTo(
    stats.models.reduce((n, r) => n + r.cost!, 0),
    8,
  )
  expect(stats.current.days).toBe(28)
  expect(stats.series).toHaveLength(30)
})
it('replaces the changed date suffix and preserves earlier reports on rotation', async () => {
  const f = fixture(temp(), dayKey())
  const older = shift(dayKey(), -5)
  const archive = path.join(path.dirname(f.claude), 'old.jsonl')
  const oldRow = JSON.parse(readFileSync(f.claude, 'utf8'))
  writeFileSync(
    archive,
    JSON.stringify({
      ...oldRow,
      timestamp: older + 'T10:00:00Z',
      requestId: 'other',
      message: { ...oldRow.message, id: 'other' },
    }) + '\n',
  )
  for (const [key, v] of Object.entries(f.env))
    if (v !== undefined && process.env[key] !== v) vi.stubEnv(key, v)
  const e = new Engine(false)
  try {
    await e.refresh()
    expect(summarize(e.data.daily).tokens).toBe(4300)
    const v = e.status.version
    await e.refresh(false)
    expect(e.status.version).toBe(v)
    f.add('2')
    await e.refresh(false)
    expect(e.status.error).toBe('')
    expect(summarize(e.data.daily).tokens).toBe(5900)
    expect(summarize(e.data.sessions).tokens).toBe(5900)
    writeFileSync(f.claude, '')
    await e.refresh(false)
    expect(summarize(e.data.daily).tokens).toBe(2700)
    expect(summarize(e.data.sessions).tokens).toBe(2700)
  } finally {
    await e.close()
  }
})
