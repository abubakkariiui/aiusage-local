#!/usr/bin/env node
import { Command, InvalidArgumentError } from 'commander'
import open from 'open'
import { Engine } from './engine.js'
import { serve } from './server.js'
import { summarize, csv } from './analytics.js'
import { groupBy, money } from './shared.js'
import { binary } from './adapter.js'
const cli = new Command()
  .name('aiusage')
  .version('0.2.2')
  .description('Local AI coding analytics')
  .option('--demo', 'use isolated in-memory sample data')
  .option('--no-open', 'skip browser launch')
  .option('--offline', 'use bundled offline prices (default)')
  .option('--provider <agent>', 'limit displayed reports to one agent', (v) => {
    if (!/^[a-z0-9-]{1,32}$/.test(v)) throw new InvalidArgumentError('Use a provider ID such as codex.')
    return v
  })
  .option('--port <port>', 'use a specific loopback port', (v) => {
    if (!/^\d+$/.test(v) || Number(v) > 65535)
      throw new InvalidArgumentError('Use a port from 0 to 65535.')
    return Number(v)
  })
  .option('--json', 'emit JSON without starting the server')
  .option('--csv', 'emit CSV without starting the server')
let action = ''
for (const [name, desc] of Object.entries({
  daily: 'Report daily usage',
  monthly: 'Report monthly usage',
  export: 'Export usage as CSV',
  doctor: 'Check local detection and pricing',
  reindex: 'Replace the cached report',
}))
  cli
    .command(name)
    .description(desc)
    .action(() => {
      action = name
    })
cli.action(() => {}).parse()
const opts = cli.opts()
async function main() {
  let engine: Engine
  try {
    engine = new Engine(!!opts.demo, opts.provider)
  } catch (e) {
    throw new Error(
      (e as Error).message.startsWith('Analytics')
        ? (e as Error).message
        : 'Unable to open local analytics storage. Check AIUSAGE_HOME.',
    )
  }
  if (action || opts.json || opts.csv) {
    const cancel = () => engine.signal.abort()
    process.once('SIGTERM', cancel)
    process.once('SIGINT', cancel)
    try {
      if (action === 'doctor') binary()
      await engine.refresh()
      if (engine.status.error) throw new Error(engine.status.error)
      if (engine.status.warning) console.error(engine.status.warning)
      const { daily } = engine.scope
      const totals = summarize(daily, engine.scope.sessions)
      const rows = Object.entries(groupBy(daily, (r) => r.day.slice(0, action === 'monthly' ? 7 : 10)))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([period, rs]) => {
          const {
            tokens,
            unattributedTokens,
            cost,
            partial,
            input,
            output,
            read,
            write,
            stored,
            estimates,
          } = summarize(rs)
          return {
            period,
            tokens,
            unattributedTokens,
            cost,
            partial,
            input,
            output,
            read,
            write,
            stored,
            estimates,
          }
        })
      if (action === 'doctor' || action === 'reindex') {
        const { sources, synced, timezone, warning, logFiles } = engine.status
        const diagnostics =
          action === 'doctor'
            ? {
                logFiles,
                agents: Object.entries(groupBy(daily, (r) => r.agent)).map(([agent, entries]) => {
                  const sessions = engine.scope.sessions.filter((r) => r.agent === agent)
                  const { tokens, cost, partial } = summarize(entries)
                  return {
                    agent,
                    tokens,
                    cost,
                    partial,
                    undatedSessions: new Set(sessions.filter((r) => !r.dates.length).map((r) => r.id))
                      .size,
                    missingPrices: [
                      ...new Set(
                        entries
                          .filter((r) => r.price === 'unknown' || r.price === 'partial')
                          .map((r) => r.model),
                      ),
                    ],
                  }
                }),
              }
            : {}
        console.log(
          JSON.stringify(
            {
              ok: true,
              ccusage: '20.1.3',
              offline: true,
              sources,
              synced,
              timezone,
              totals,
              warning,
              ...diagnostics,
            },
            null,
            2,
          ),
        )
      } else if (opts.csv || action === 'export')
        console.log(
          csv(daily, [
            'day',
            'agent',
            'model',
            'tokens',
            'input',
            'output',
            'read',
            'write',
            'cost',
            'price',
          ]),
        )
      else if (opts.json) console.log(JSON.stringify({ [action || 'daily']: rows, totals }))
      else if (!rows.length) console.log('No usage found. Check Claude projects and Codex sessions.')
      else
        console.table(
          rows.map((r) => ({
            period: r.period,
            tokens: r.tokens,
            USD: money(r.cost) + (r.partial ? ' partial' : ''),
          })),
        )
    } finally {
      await engine.close()
    }
    return
  }
  const server = await serve(engine, opts.port).catch(async (e) => {
    await engine.close()
    throw e
  })
  const launch = async () => {
    try {
      const child = await open(server.url)
      child.on('error', () => console.error('Open the printed URL manually.'))
      child.on('exit', (code) => {
        if (code) console.error('Open the printed URL manually.')
      })
    } catch {
      console.error('Open the printed URL manually.')
    }
  }
  console.log('\n  AIUsage' + (opts.demo ? ' · Demo' : '') + '   ' + server.url + '\n')
  let closing = false
  const stdin = process.stdin
  const raw = stdin.isRaw
  async function shutdown() {
    if (closing) return
    closing = true
    if (stdin.isTTY) {
      stdin.setRawMode(!!raw)
      stdin.pause()
    }
    await server.close()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  if (stdin.isTTY) {
    console.log('  O  Open    R  Refresh    Q  Quit\n')
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', (key) => {
      const k = key.toString().toLowerCase()
      if (k === 'q' || k === '\x03') void shutdown()
      if (k === 'o') void launch()
      if (k === 'r') void engine.refresh()
    })
  }
  if (opts.open) void launch()
  engine.start()
}
main().catch((e) => {
  const msg = e instanceof Error ? e.message : ''
  console.error(
    /^(Port |Analytics |Unable to open|Could not (parse|reconcile|validate)|ccusage |Unsupported or missing|Inaccessible usage|Malformed or unfinished|Refresh failed)/.test(
      msg,
    )
      ? msg
      : 'Unable to start AIUsage. Check Node.js, local permissions and port.',
  )
  process.exitCode = 1
})
