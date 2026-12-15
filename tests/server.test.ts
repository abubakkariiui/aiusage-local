import { expect, it } from 'vitest'
import { serve } from '../src/server.js'
import { Engine } from '../src/engine.js'
import http from 'node:http'
import net from 'node:net'
import { dayKey, shift } from '../src/shared.js'

it('includes all available dates and undated sessions without relaxing custom range validation', async () => {
  const engine = new Engine(true)
  const server = await serve(engine, 0)
  try {
    await engine.refresh()
    const get = (path: string) => fetch(server.url + '/api/' + path)
    const oldDay = shift(dayKey(), -1600)
    const past = { ...engine.data.daily[0], agent: 'codex', day: oldDay }
    engine.data.daily.push(past)
    engine.data.sessions.push({ ...engine.data.sessions[0], id: 'undated', agent: 'codex', dates: [] })
    const rows = engine.data.daily.filter((r) => r.agent === 'codex')
    const all = await (await get('overview?range=all&agent=codex')).json()
    expect(all.from).toBe(oldDay)
    expect(all.to).toBe(dayKey())
    expect(all.previous).toBeNull()
    expect(all.interval).toBe('month')
    expect(all.current.tokens).toBe(rows.reduce((n, r) => n + r.tokens, 0))
    expect(all.current.cost).toBeCloseTo(
      rows.reduce((n, r) => n + (r.cost ?? 0), 0),
      8,
    )
    expect(all.series[0].tokens).toBe(past.tokens)
    expect(all.series.at(-1).end).toBe(dayKey())
    const sessions = await (await get('sessions?range=all&agent=codex&q=undated')).json()
    expect(sessions.count).toBe(1)
    expect((await (await get('sessions?agent=codex&q=undated')).json()).count).toBe(0)
    const csv = await (await get('exports?range=all&agent=codex')).text()
    expect(csv).toContain(oldDay)
    expect(csv.split('\n')).toHaveLength(rows.length + 1)
    expect((await get('overview?from=' + oldDay)).status).toBe(400)
    expect((await get('overview?range=all&from=' + oldDay)).status).toBe(400)
    expect((await get('overview?range=other')).status).toBe(400)
    const empty = await (await get('overview?range=all&agent=absent')).json()
    expect(empty.current.tokens).toBe(0)
    expect(empty.series).toHaveLength(1)
  } finally {
    await server.close()
  }
})
it('protects loopback, validates mutations, pages, queries and exports', async () => {
  const engine = new Engine(true)
  const server = await serve(engine, 0)
  try {
    await engine.refresh()
    const url = server.url
    expect((await fetch(url + '/api/no-route')).status).toBe(404)
    expect(
      (await fetch(url + '/api/status', { headers: { origin: 'https://untrusted.example' } })).status,
    ).toBe(403)
    const code = await new Promise((resolve) =>
      http.get(url + '/api/status', { headers: { Host: 'untrusted.example' } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      }),
    )
    expect(code).toBe(403)
    expect((await fetch(url + '/api/models?size=150')).status).toBe(400)
    expect((await fetch(url + '/api/overview?from=../../etc')).status).toBe(400)
    expect((await fetch(url + '/api/exports?path=C:/Users')).status).toBe(400)
    const post = (origin: string, token: string) =>
      fetch(url + '/api/preferences', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json', 'X-AIUsage-Token': token },
        body: JSON.stringify({ ...engine.store.prefs, theme: 'light' }),
      })
    expect((await post(url, 'wrong')).status).toBe(403)
    expect((await post('https://bad.example', engine.status.csrf)).status).toBe(403)
    expect((await post(url, engine.status.csrf)).status).toBe(200)
    expect(engine.store.prefs.theme).toBe('light')
    const rows = await (await fetch(url + '/api/sessions?agent=codex&size=3&sort=tokens')).json()
    expect(rows.items).toHaveLength(3)
    expect(rows.items[0].tokens).toBeGreaterThanOrEqual(rows.items[1].tokens)
    const csv = await (await fetch(url + '/api/exports?agent=codex')).text()
    expect(csv).toContain('"codex"')
    expect(csv).not.toMatch(/claude|gemini|Users|sessions/)
  } finally {
    await server.close()
  }
})
it('falls back on busy 4567, explains explicit conflict and releases the socket', async () => {
  const blocker = net.createServer()
  const own = await new Promise<boolean>((r) =>
    blocker.once('error', () => r(false)).listen(4567, '127.0.0.1', () => r(true)),
  )
  try {
    const e = new Engine(true)
    await expect(serve(e, 4567)).rejects.toThrow(/another --port/)
    await e.close()
    const s = await serve(new Engine(true))
    const port = Number(new URL(s.url).port)
    expect(port).not.toBe(4567)
    await s.close()
    const next = await serve(new Engine(true), port)
    await next.close()
  } finally {
    if (own) blocker.close()
  }
})
