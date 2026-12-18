import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, delimiter, basename } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { once } from 'node:events'
import net from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { fixture } from '../tests/fixture.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const tar = resolve(`${process.env.npm_package_name}-${process.env.npm_package_version}.tgz`)
const root = mkdtempSync(join(tmpdir(), 'AIUsage pack Ω '))
const project = join(root, 'install'),
  cwd = join(root, 'other directory')
mkdirSync(project)
mkdirSync(cwd)
writeFileSync(join(project, 'package.json'), '{"name":"local-check","private":true}')
execFileSync(
  process.execPath,
  [
    process.env.npm_execpath,
    'install',
    '--omit=dev',
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    tar,
  ],
  { cwd: project, stdio: 'inherit' },
)
const modules = join(project, 'node_modules')
for (const name of ['vite', 'typescript', 'tsx', 'vitest', '@playwright/test'])
  assert(!existsSync(join(modules, name)))
const pkg = join(modules, 'aiusage-local')
const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
assert.equal(manifest.name, 'aiusage-local')
assert.equal(manifest.version, process.env.npm_package_version)
assert.deepEqual(manifest.dependencies, {})
assert(!existsSync(join(modules, 'ccusage')))
const bin = join(pkg, manifest.bin.aiusage)
assert(readFileSync(bin, 'utf8').startsWith('#!/usr/bin/env node'))
assert(existsSync(join(modules, '.bin', process.platform === 'win32' ? 'aiusage.cmd' : 'aiusage')))
const now = new Date()
const today = [
  now.getFullYear(),
  String(now.getMonth() + 1).padStart(2, '0'),
  String(now.getDate()).padStart(2, '0'),
].join('-')
const f = fixture(join(root, 'fake home'), today)
const env = {
  ...f.env,
  NODE_PATH: '',
  PATH: process.env.SystemRoot ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin',
}
const cli = (...args) =>
  execFileSync(process.execPath, [bin, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000,
  })
// Exercise npm's generated shim as well as the actual package entry point.
const shimEnv = {
  ...env,
  PATH: [join(modules, '.bin'), dirname(process.execPath), env.PATH].join(delimiter),
}
const shimOpts = { env: shimEnv, cwd, encoding: 'utf8', timeout: 30000 }
const shimOutput =
  process.platform === 'win32'
    ? execFileSync(
        process.env.ComSpec,
        ['/d', '/c', 'aiusage.cmd --offline --provider codex --json'],
        shimOpts,
      )
    : execFileSync(
        join(modules, '.bin', 'aiusage'),
        ['--offline', '--provider', 'codex', '--json'],
        shimOpts,
      )
assert.equal(JSON.parse(shimOutput).totals.tokens, 1100)
assert(cli('--help').includes('doctor'))
assert.equal(cli('--version').trim(), manifest.version)
assert(cli('daily').includes('2700'))
assert.equal(JSON.parse(cli('monthly', '--json')).totals.tokens, 2700)
assert.equal(JSON.parse(cli('--json')).totals.tokens, 2700)
assert.equal(JSON.parse(cli('--offline', '--provider', 'codex', '--json')).totals.tokens, 1100)
assert(!/Users|secret|rollout/.test(cli('export', '--csv')))
for (const cmd of ['doctor', 'reindex']) assert(JSON.parse(cli(cmd)).ok)
async function start(demo, graceful = false) {
  const args = [bin, '--no-open', '--port', '0']
  if (demo) args.push('--demo')
  // Windows process.kill terminates immediately. Exercise the JS signal handler
  // separately using IPC to raise SIGTERM inside a third, test-only launch.
  if (graceful)
    args.unshift(
      '--import',
      'data:text/javascript,' +
        encodeURIComponent(
          "process.once('message',()=>{process.disconnect();process.emit('SIGTERM')})",
        ),
    )
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: graceful ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  })
  const exited = once(child, 'exit')
  let output = '',
    url
  child.stdout.on('data', (d) => {
    output += d
  })
  child.stderr.on('data', (d) => {
    output += d
  })
  try {
    for (let i = 0; i < 150 && !url; i++) {
      await delay(100)
      url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    }
    assert(url, 'Missing local URL')
    const html = await (await fetch(url + '/sessions')).text()
    assert(html.includes('id="root"'))
    for (const match of html.matchAll(/(?:href|src)="(\/[^"]+)"/g)) {
      const asset = await fetch(url + match[1])
      assert.equal(asset.status, 200)
      if (match[1].endsWith('.css')) {
        const font = (await asset.text()).match(/\/assets\/[\w-]+\.woff2/)?.[0]
        assert(font)
        assert.equal((await fetch(url + font)).status, 200)
      }
    }
    let status
    for (let i = 0; i < 100; i++) {
      status = await (await fetch(url + '/api/status')).json()
      if (status.synced && !status.busy) break
      await delay(150)
    }
    assert.equal(status.demo, demo)
    assert.equal(status.error, '')
    if (graceful) assert.match(status.warning, /Skipped 1 malformed/)
    assert(status.synced)
    const data = await (await fetch(url + '/api/overview')).json()
    const lifetime = await (await fetch(url + '/api/overview?range=all')).json()
    assert.equal(lifetime.previous, null)
    assert.equal(
      lifetime.current.tokens,
      lifetime.series.reduce((sum, point) => sum + point.tokens, 0),
    )
    if (demo) assert(lifetime.current.tokens > data.current.tokens)
    else assert.equal(lifetime.current.tokens, data.current.tokens)
    if (demo) assert(data.agents.length >= 3)
    else {
      assert.equal(data.current.tokens, graceful ? 3850 : 2700)
      assert.equal(data.current.unattributedTokens, graceful ? 50 : 0)
      assert.equal(data.current.partial, false)
      assert(Math.abs(data.current.cost - (graceful ? 0.02905 : 0.027025)) < 1e-10)
      assert.equal(data.current.sessions, graceful ? 3 : 2)
    }
    assert.equal((await fetch(url + '/api/missing')).status, 404)
    console.log(demo ? 'Demo' : 'Isolated fixture', url, data.current.tokens, 'tokens')
  } finally {
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 10000)
    if (graceful && child.connected) child.send('quit')
    else child.kill('SIGTERM')
    const [code] = await exited
    clearTimeout(watchdog)
    if (graceful) assert.equal(code, 0)
  }
  const listener = net.createServer()
  listener.listen(Number(new URL(url).port), '127.0.0.1')
  await once(listener, 'listening')
  listener.close()
}
await start(true)
await start(false)
f.addCodexGap()
writeFileSync(f.codex, '{', { flag: 'a' })
await start(false, true)
const archived = join(env.CODEX_HOME, 'archived_sessions')
mkdirSync(archived)
writeFileSync(join(archived, basename(f.codex) + '.zst'), zstdCompressSync(readFileSync(f.codex)))
renameSync(f.codex, join(root, 'uncompressed-backup'))
const doctor = cli('doctor')
assert(!/Users|secret|rollout|fake home|\.jsonl/.test(doctor))
const diagnostics = JSON.parse(doctor)
assert.equal(diagnostics.totals.tokens, 3850)
assert.equal(diagnostics.logFiles.compressed, 1)
assert.equal(diagnostics.logFiles.archived, 1)
assert.equal(diagnostics.agents.find((a) => a.agent === 'codex').undatedSessions, 0)
console.log('Installed CLI reports, assets, API, deep link, shutdown and port reuse passed.')
