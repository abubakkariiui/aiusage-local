import Fastify from 'fastify'
import assets from '@fastify/static'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { matches, overview, rank, slice, csv, historyWindow } from './analytics.js'
import { dayKey, shift, span, type Listing } from './shared.js'
import type { Engine } from './engine.js'
const label = z
  .string()
  .max(96)
  .regex(/^[^/\\\x00-\x1f]*$/)
const query = z.strictObject({
  range: z.literal('all').optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  agent: label.optional(),
  model: label.optional(),
  q: label.default(''),
  sort: z.enum(['cost', 'tokens', 'sessions', 'name', 'last', 'days', 'read']).default('cost'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  size: z.coerce.number().int().min(1).max(100).default(15),
  group: z.enum(['daily', 'sessions', 'projects', 'agents', 'models']).default('daily'),
})
const amount = z.number().min(0).max(1e9)
const budgets = z.strictObject({
  daily: amount,
  weekly: amount,
  monthly: amount,
  subscription: amount,
})
const preferences = z.strictObject({
  theme: z.enum(['dark', 'light']),
  watch: z.boolean(),
  notifications: z.boolean(),
  aliases: z.record(z.string().regex(/^(?:[a-f0-9]{16}|demo-\d+|unknown)$/), label),
})
export async function serve(engine: Engine, port?: number) {
  const app = Fastify({ logger: false, bodyLimit: 65536, forceCloseConnections: true })
  let host = ''
  const clients = new Set<import('node:http').ServerResponse>()
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    })
    const origin = 'http://' + host
    if (
      !host ||
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site' ||
      (!['HEAD', 'GET'].includes(req.method) &&
        (req.headers.origin !== origin || req.headers['x-aiusage-token'] !== engine.status.csrf))
    )
      return reply.code(403).send({ error: 'Forbidden' })
  })
  app.setErrorHandler((err, req, res) =>
    res
      .code(err instanceof z.ZodError ? 400 : ((err as { statusCode?: number }).statusCode ?? 500))
      .send({ error: 'Invalid request or unavailable data' }),
  )
  const send = (version: number) => {
    for (const res of clients) res.write('data: ' + JSON.stringify({ version }) + '\n\n')
  }
  const progress = (value: unknown) => {
    for (const res of clients) res.write('event: progress\ndata: ' + JSON.stringify(value) + '\n\n')
  }
  engine.on('progress', progress)
  engine.on('change', send)
  app.get('/api/events', (req, reply) => {
    reply.hijack()
    const res = reply.raw
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    })
    clients.add(res)
    res.write('retry: 2000\ndata: ' + JSON.stringify({ version: engine.status.version }) + '\n\n')
    res.once('close', () => clients.delete(res))
  })
  app.get('/api/status', () => engine.status)
  app.get('/api/preferences', () => engine.store.prefs)
  app.get('/api/budgets', () => engine.budget())
  app.post('/api/preferences', (req) => {
    engine.preferences(preferences.parse(req.body))
    return engine.store.prefs
  })
  app.post('/api/budgets', (req) => {
    engine.limits(budgets.parse(req.body))
    return engine.budget()
  })
  app.post('/api/refresh', (_, reply) => {
    void engine.refresh()
    return reply.code(202).send({ ok: true })
  })
  app.post('/api/clear', (req, reply) => {
    z.strictObject({ confirm: z.literal(true) }).parse(req.body)
    if (engine.status.busy) return reply.code(409).send({ error: 'Wait for sync to finish' })
    engine.clear()
    return { ok: true }
  })
  for (const route of [
    'overview',
    'timeseries',
    'insights',
    'agents',
    'models',
    'sessions',
    'projects',
    'exports',
  ] as const) {
    app.get('/api/' + route, async (req, reply) => {
      const args = query.parse(req.query)
      if (args.range && (args.from || args.to))
        return reply.code(400).send({ error: 'All time cannot include fixed dates' })
      const bounds =
        args.range === 'all'
          ? historyWindow(engine.scope, args)
          : { from: args.from ?? shift(dayKey(), -29), to: args.to ?? dayKey() }
      const f = { ...args, ...bounds }
      const length = span(f.from, f.to)
      if (!args.range && (length < 1 || length > 1096))
        return reply.code(400).send({ error: 'Choose 1 to 1,096 days or All time' })
      const history = engine.scope
      const data =
        route === 'exports' && args.group === 'daily' ? history : await engine.forRange(f)
      if (route === 'overview' || route === 'timeseries' || route === 'insights') {
        const result = overview(data, f)
        return route === 'overview'
          ? result
          : route === 'timeseries'
            ? result.series
            : result.insights
      }
      const range = slice(data, f)
      const group = route === 'exports' ? args.group : route
      const download = (content: string) =>
        reply
          .type('text/csv; charset=utf-8')
          .header('Content-Disposition', 'attachment; filename="aiusage-' + group + '.csv"')
          .send(content)
      if (group === 'daily')
        return download(
          csv(range.daily, [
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
      const { sort, order, page, size } = args
      const clientSearch =
        group === 'sessions' && /^(?:cli|desktop|vs code|exec|jetbrains|cursor)$/i.test(args.q)
      const rows = rank(range, group, engine.store.prefs.aliases)
        .filter((r) =>
          clientSearch
            ? r.clients?.some((c) => c.toLowerCase() === args.q.toLowerCase())
            : [r.name, r.key, r.project, ...r.mix, ...r.agents, ...(r.clients ?? [])]
                .join(' ')
                .toLowerCase()
                .includes(args.q.toLowerCase()),
        )
        .sort((a, b) => {
          const x = a[sort] ?? -1,
            y = b[sort] ?? -1
          return (order === 'desc' ? -1 : 1) * (x < y ? -1 : x > y ? 1 : 0)
        })
      if (route === 'exports')
        return download(
          csv(rows, [
            'name',
            'agent',
            'mix',
            'clients',
            'tokens',
            'input',
            'output',
            'read',
            'write',
            'cost',
            'partial',
            'sessions',
            'days',
            'last',
          ]),
        )
      const items = rows.slice((page - 1) * size, page * size)
      // Compare only the visible sessions, keeping agent and model filters intact.
      if (group === 'sessions' && !args.range && items.length) {
        const visible = new Map(items.map((item) => [item.key, item]))
        const sessions = history.sessions.filter((r) => visible.has(r.id) && matches(f, r))
        for (const full of rank({ sessions, daily: [] }, 'sessions')) {
          const item = visible.get(full.key)!
          if (full.dates.length > item.dates.length) {
            const { tokens, cost, partial, dates } = full
            item.fullSession = { tokens, cost, partial, dates }
          }
        }
      }
      const overlap =
        group === 'sessions'
          ? range.overlap
              .filter((r) =>
                [r.id, r.name, r.agent].join(' ').toLowerCase().includes(args.q.toLowerCase()),
              )
              .slice((page - 1) * size, page * size)
              .map(({ id, name, dates, agent }) => ({ id, name, dates, agent }))
          : []
      return {
        overlap,
        count: rows.length,
        items,
        limited: range.limited,
        undated: range.limited - range.overlap.length,
      } satisfies Listing
    })
  }
  await app.register(assets, {
    root: fileURLToPath(new URL('./web', import.meta.url)),
    wildcard: false,
  })
  app.setNotFoundHandler((req, reply) =>
    req.method === 'GET' &&
    /^\/(overview|live|agents|models|projects|sessions|settings|budgets|insights|wrapped)?$/.test(
      req.url.split('?')[0],
    )
      ? reply.sendFile('index.html')
      : reply.code(404).send({ error: 'Not found' }),
  )
  const listen = (p: number) => app.listen({ host: '127.0.0.1', port: p })
  let url
  try {
    url = await listen(port ?? 4567)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    if (port !== undefined)
      throw new Error(
        'Port ' + port + ' is busy. Choose another --port or omit it for automatic fallback.',
      )
    url = await listen(0)
  }
  host = new URL(url).host
  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': ping\n\n')
  }, 15000)
  return {
    url,
    close: async () => {
      clearInterval(heartbeat)
      engine.off('progress', progress)
      engine.off('change', send)
      for (const client of clients) client.end()
      await app.close()
      await engine.close()
    },
  }
}
