import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, basename, relative, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { fixture, isolated } from './fixture.mjs'
import { Scanner } from '../src/sources.js'
import { Engine } from '../src/engine.js'
import { report } from '../src/adapter.js'
import { slice, summarize } from '../src/analytics.js'
import { dayKey } from '../src/shared.js'

const temp = () => mkdtempSync(join(tmpdir(), 'aiusage extension Ω '))
const signal = new AbortController().signal
const load = async (env: NodeJS.ProcessEnv) => {
  const scan = await new Scanner().scan(signal, env)
  return report(signal, scan.meta, scan.env)
}
afterEach(() => vi.unstubAllEnvs())

it.runIf(process.platform === 'win32')(
  'finds Windows profile usage alongside a distinct terminal HOME and respects overrides',
  async () => {
    const profile = fixture(temp())
    const terminal = fixture(temp())
    writeFileSync(terminal.codex, '')
    writeFileSync(
      terminal.claude,
      readFileSync(terminal.claude, 'utf8').replace('req1', 'req2').replace('msg1', 'msg2'),
    )
    const env: NodeJS.ProcessEnv = { ...profile.env, HOME: terminal.env.HOME }
    expect(summarize((await load(env)).daily).tokens).toBe(2700)
    delete env.CODEX_HOME
    delete env.CLAUDE_CONFIG_DIR
    const data = await load(env)
    expect(summarize(data.daily).tokens).toBe(4300)
    expect(summarize(data.daily.filter((row) => row.agent === 'codex')).cost).toBeCloseTo(0.002025, 8)
  },
)

it('resolves ~, relative overrides and comma-separated Codex homes before changing directories', async () => {
  const f = fixture(temp())
  const env = {
    ...f.env,
    CODEX_HOME: temp() + ',' + relative(process.cwd(), f.env.CODEX_HOME),
    CLAUDE_CONFIG_DIR: '~/.claude',
  }
  const data = await load(env)
  expect(summarize(data.daily).tokens).toBe(2700)
  expect(data.sessions.map((s) => s.name)).toEqual(['atlas', 'atlas'])
})

it('keeps archived and compressed Codex sessions visible in dated reports without double counting a restored copy', async () => {
  const f = fixture(temp(), dayKey())
  const archive = join(f.env.CODEX_HOME, 'archived_sessions')
  mkdirSync(archive)
  const file = join(archive, basename(f.codex))
  const bytes = readFileSync(f.codex)
  renameSync(f.codex, file)
  const scanner = new Scanner()
  const check = async () => {
    const scan = await scanner.scan(signal, f.env)
    scanner.commit(scan.signature)
    const data = await report(signal, scan.meta, scan.env)
    const result = slice(data, { from: dayKey(), to: dayKey(), agent: 'codex' })
    expect(summarize(result.sessions)).toMatchObject({ tokens: 1100, cost: 0.002025 })
    expect(summarize(result.daily).tokens).toBe(1100)
    expect(result.sessions[0].name).toBe('atlas')
    return scan
  }
  await check()
  renameSync(file, join(f.env.HOME, 'saved'))
  writeFileSync(file + '.zst', zstdCompressSync(bytes))
  expect((await check()).since).toBe(dayKey())
  writeFileSync(file, bytes)
  await check()
  const active = join(f.env.CODEX_HOME, 'sessions', basename(file))
  writeFileSync(active, bytes)
  await check()
})

it('uses the parent session for nested Claude Code subagent logs', async () => {
  const f = fixture(temp(), dayKey())
  const nested = join(dirname(f.claude), 'test', 'subagents', 'agent-one.jsonl')
  mkdirSync(dirname(nested), { recursive: true })
  renameSync(f.claude, nested)
  const data = await load(f.env)
  const result = slice(data, { from: dayKey(), to: dayKey(), agent: 'claude' })
  expect(summarize(result.daily).tokens).toBe(1600)
  expect(summarize(result.sessions).tokens).toBe(1600)
  expect(result.sessions[0].name).toBe('atlas')
})

it('tolerates damaged compressed files and ignores a stale compressed twin', async () => {
  const f = fixture(temp())
  writeFileSync(f.codex + '.zst', 'invalid archive')
  const scanner = new Scanner()
  const active = await scanner.scan(signal, f.env)
  expect(active.skipped).toBe(0)
  expect(active.logFiles).toMatchObject({ codex: 1, compressed: 0 })
  renameSync(f.codex, join(f.env.HOME, 'saved'))
  const damaged = await scanner.scan(signal, f.env)
  expect(damaged.skipped).toBe(1)
  expect(damaged.logFiles).toMatchObject({ codex: 1, compressed: 1 })
})

it('updates Cline extension usage from VS Code storage before the next full reconciliation', async () => {
  const env = isolated(temp())
  for (const [key, value] of Object.entries(env)) if (value !== undefined) vi.stubEnv(key, value)
  const engine = new Engine(false)
  try {
    await engine.refresh()
    expect(engine.status.error).toBe('')
    const file = join(
      process.platform === 'darwin' ? join(env.HOME, 'Library', 'Application Support') : env.APPDATA,
      'Code',
      'User',
      'globalStorage',
      'saoudrizwan.claude-dev',
      'tasks',
      'private-task',
      'ui_messages.json',
    )
    mkdirSync(dirname(file), { recursive: true })
    const msg = {
      ts: Date.now(),
      type: 'say',
      say: 'api_req_started',
      modelInfo: { modelId: 'claude-sonnet-4-20250514', providerId: 'anthropic' },
      text: JSON.stringify({
        tokensIn: 100,
        tokensOut: 20,
        cacheReads: 5,
        cacheWrites: 10,
        cost: 0.001,
      }),
    }
    writeFileSync(file, JSON.stringify([msg, { ...msg, partial: true, ts: Date.now() - 86400000 }]))
    await engine.refresh(false)
    expect(engine.status.error).toBe('')
    const data = slice(engine.data, { from: dayKey(), to: dayKey() })
    expect(summarize(data.daily)).toMatchObject({ tokens: 135, cost: 0.001 })
    expect(summarize(data.sessions).tokens).toBe(135)
    expect(JSON.stringify([engine.status, engine.data])).not.toMatch(
      /private-task|globalStorage|ui_messages/,
    )
  } finally {
    await engine.close()
  }
})
