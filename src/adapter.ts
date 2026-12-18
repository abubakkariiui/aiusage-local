import { hash } from './identity.js'
import {
  dayKey,
  agentName,
  type Client,
  type Snapshot,
  type Session,
  type Usage,
} from './shared.js'
import { estimate, type Prices } from './pricing.js'
import type { Event } from './usage.js'

export type Meta = {
  dates: string[]
  project: string
  name: string
  clients?: Client[]
  events?: Event[]
}
export class SourceError extends Error {}
export type Indexed = Usage & { day: string; id: string; last: string }

export function* events(meta: Map<string, Meta>, rates: Prices = []): Generator<Indexed> {
  const winners = new Map<string, Event>()
  for (const [key, m] of meta)
    for (const e of m.events ?? []) {
      if (!e.request) continue
      const request = key.split(':')[0] + ':' + e.request
      const prev = winners.get(request)
      if (!prev || e.tokens > prev.tokens) winners.set(request, e)
    }
  const seen = new Set<string>()
  for (const [key, info] of meta) {
    const agent = key.split(':')[0],
      id = agent + '-' + hash(key)
    for (const e of info.events ?? []) {
      if (e.request) {
        const request = agent + ':' + e.request
        if (winners.get(request) !== e || seen.has(request)) continue
        seen.add(request)
      }
      const day = dayKey(new Date(e.last))
      const cost = e.stored ?? estimate(e, day, rates)
      const { input, output, read, write, model, tokens, last } = e
      yield {
        day,
        id,
        agent,
        model,
        input,
        output,
        read,
        write,
        tokens,
        last,
        cost,
        price: e.stored != null ? 'stored' : cost == null ? 'unknown' : 'estimate',
      }
    }
  }
}
function merge(a: Usage, b: Usage) {
  for (const k of ['input', 'output', 'read', 'write', 'tokens'] as const) a[k] += b[k]
  if (b.cost !== null) a.cost = (a.cost ?? 0) + b.cost
  if (a.price !== b.price)
    a.price =
      ['unknown', 'partial'].includes(a.price) || ['unknown', 'partial'].includes(b.price)
        ? 'partial'
        : 'estimate'
}
export function aggregate(rows: Iterable<Indexed>, metadata: Map<string, Meta>): Snapshot {
  const daily = new Map<string, Snapshot['daily'][number]>()
  const sessions = new Map<string, Session>()
  const dates = new Map<string, Set<string>>()
  for (const row of rows) {
    const { day, last, id, ...value } = row
    const key = day + ':' + row.agent + ':' + row.model
    const gap = Math.max(0, value.tokens - value.input - value.output - value.write - value.read)
    const d = daily.get(key)
    const counted = { ...value, tokens: value.tokens - gap }
    if (d) merge(d, counted)
    else daily.set(key, { ...counted, day })
    if (gap) {
      const other = day + ':' + row.agent + ':Unattributed'
      const prev = daily.get(other)
      if (prev) prev.tokens += gap
      else
        daily.set(other, {
          agent: row.agent,
          day,
          model: 'Unattributed',
          input: 0,
          output: 0,
          read: 0,
          write: 0,
          tokens: gap,
          cost: null,
          price: 'included',
        })
    }
    const sid = id + ':' + row.model
    const s = sessions.get(sid)
    if (s) {
      merge(s, value)
      if (!s.last || last > s.last) s.last = last
    } else {
      const info = metadata.get(id)
      sessions.set(sid, {
        ...value,
        id,
        last,
        project: info?.project ?? 'unknown',
        name: info?.name ?? 'Unknown project',
        clients: info?.clients,
        dates: [],
      })
    }
    const days = dates.get(id) ?? new Set<string>()
    days.add(day)
    dates.set(id, days)
  }
  for (const row of sessions.values()) row.dates = [...dates.get(row.id)!].sort()
  const totals = [...daily.values()].sort((a, b) => a.day.localeCompare(b.day))
  return {
    daily: totals,
    sessions: [...sessions.values()],
    sources: [...new Set(totals.map((r) => agentName(r.agent)))],
  }
}
export function identities(meta: Map<string, Meta>) {
  return new Map([...meta].map(([key, m]) => [key.split(':')[0] + '-' + hash(key), m]))
}
export function report(
  signal: AbortSignal,
  meta: Map<string, Meta>,
  _env = process.env,
  since?: string,
  until?: string,
) {
  signal.throwIfAborted()
  return aggregate(
    [...events(meta)].filter((e) => (!since || e.day >= since) && (!until || e.day <= until)),
    identities(meta),
  )
}
