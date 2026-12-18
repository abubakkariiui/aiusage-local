import {
  dayKey,
  shift,
  span,
  days,
  local,
  groupBy,
  money,
  agentName,
  type Usage,
  type Session,
  type Summary,
  type Snapshot,
  type Filter,
  type Group,
  type Overview,
  type Item,
  type Insight,
} from './shared.js'
export function summarize(rows: Usage[], sessions: Session[] = []): Summary {
  const s: Summary = {
    tokens: 0,
    unattributedTokens: 0,
    cost: 0,
    partial: false,
    days: 0,
    sessions: new Set(sessions.map((r) => r.id)).size,
    read: 0,
    write: 0,
    input: 0,
    output: 0,
    stored: 0,
    estimates: 0,
  }
  let unknown = 0
  let priced = 0
  const active = new Set<string>()
  for (const r of rows) {
    s.tokens += r.tokens
    s.cost! += r.cost ?? 0
    s.read += r.read
    s.write += r.write
    s.input += r.input
    s.output += r.output
    if (r.model === 'Unattributed') s.unattributedTokens += r.tokens
    if (r.cost !== null) priced++
    else if (r.price !== 'included') unknown++
    if (r.price === 'partial') s.partial = true
    if (r.price === 'stored') s.stored++
    if (r.price === 'estimate') s.estimates++
    if ('day' in r) active.add(String(r.day))
    else if ('dates' in r) for (const d of r.dates as string[]) active.add(d)
  }
  if (rows.length && !priced) s.cost = null
  else if (unknown) s.partial = true
  s.days = active.size
  return s
}
export function matches(f: Partial<Filter>, r: Usage) {
  return (!f.agent || r.agent === f.agent) && (!f.model || r.model === f.model)
}
export function historyWindow(data: Snapshot, filter: Partial<Filter>) {
  let from = dayKey(),
    to = from
  for (const r of data.daily) {
    if (!matches(filter, r)) continue
    if (r.day < from) from = r.day
    if (r.day > to) to = r.day
  }
  return { from, to }
}
export function slice(data: Snapshot, f: Filter) {
  const inside = (d: string) => d >= f.from && d <= f.to
  const daily = data.daily.filter((r) => matches(f, r) && inside(r.day))
  const sessions: Session[] = []
  const limited = new Set<string>()
  const overlap = new Map<string, Session>()
  for (const r of data.sessions) {
    if (!matches(f, r)) continue
    if (f.range === 'all') sessions.push(r)
    else if (!r.dates.length || (r.dates.some(inside) && !r.dates.every(inside))) {
      limited.add(r.id)
      if (r.dates.length) overlap.set(r.id, r)
    } else if (r.dates.every(inside)) sessions.push(r)
  }
  return { daily, sessions, limited: limited.size, overlap: [...overlap.values()] }
}
export function rank(
  data: Pick<Snapshot, 'daily' | 'sessions'>,
  group: Group,
  aliases: Record<string, string> = {},
): Item[] {
  const by = (r: Usage) =>
    group === 'agents'
      ? r.agent
      : group === 'models'
        ? r.model
        : group === 'projects'
          ? (r as Session).project
          : (r as Session).id
  const linked = groupBy(data.sessions, by)
  const rows: Record<string, Usage[]> =
    group === 'sessions' || group === 'projects' ? linked : groupBy(data.daily, by)
  return Object.entries(rows)
    .map(([key, values]) => {
      const list = linked[key] ?? []
      const mix = [...new Set(values.map((r) => r.model))]
      const agents = [...new Set(values.map((r) => r.agent))]
      const project = aliases[list[0]?.project] || list[0]?.name || 'Unknown project'
      const name = group === 'agents' ? agentName(key) : group === 'projects' ? project : key
      const breakdown = Object.entries(groupBy(values, (r) => r.model)).map(([name, rows]) => {
        const { tokens, cost, partial } = summarize(rows)
        return { name, tokens, cost, partial }
      })
      return {
        ...summarize(values, list),
        clients: [...new Set(list.flatMap((r) => r.clients ?? []))],
        name,
        key,
        breakdown,
        mix,
        agents,
        model: mix.length === 1 ? mix[0] : '',
        agent: agents.length === 1 ? agents[0] : '',
        project,
        last: list.reduce((max, r) => ((r.last ?? '') > max ? r.last! : max), ''),
        dates: [...new Set(list.flatMap((r) => r.dates))].sort(),
      }
    })
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1))
}
function months(from: string, to: string) {
  const periods: { day: string; end: string }[] = []
  for (let day = from; day <= to;) {
    const end = local(day)
    end.setMonth(end.getMonth() + 1, 0)
    const last = dayKey(end)
    periods.push({ day, end: last > to ? to : last })
    if (last >= to) break
    day = shift(last, 1)
  }
  return periods
}
export function overview(data: Snapshot, f: Filter): Overview {
  const range = slice(data, f),
    n = span(f.from, f.to)
  const prev =
    f.range === 'all' ? null : slice(data, { ...f, from: shift(f.from, -n), to: shift(f.from, -1) })
  const current = summarize(range.daily, range.sessions),
    previous = prev ? summarize(prev.daily, prev.sessions) : null
  const monthly = f.range === 'all' && n > 120
  const period = (day: string) => (monthly ? day.slice(0, 7) : day)
  const byPeriod = groupBy(range.daily, (r) => period(r.day))
  const datedSessions = groupBy(
    range.sessions.filter((s) => s.dates.length && period(s.dates[0]) === period(s.dates.at(-1)!)),
    (r) => period(r.dates[0]),
  )
  const periods = monthly ? months(f.from, f.to) : days(f.from, f.to).map((day) => ({ day, end: day }))
  const series = periods.map(({ day, end }) => {
    const rows = byPeriod[period(day)] ?? []
    const split = Object.fromEntries(
      Object.entries(groupBy(rows, (r) => r.agent)).map(([a, rs]) => [a, summarize(rs)]),
    )
    return { ...summarize(rows, datedSessions[period(day)]), day, end, split }
  })
  const heat: Record<string, number> = {}
  const today = dayKey(),
    yearStart = shift(today, -364)
  for (const r of data.daily)
    if (matches(f, r) && r.day >= yearStart && r.day <= today)
      heat[r.day] = (heat[r.day] ?? 0) + r.tokens
  const agents = rank(range, 'agents'),
    models = rank(range, 'models')
  const insights: Insight[] = []
  if (!current.partial && current.cost && current.cost > 0) {
    const top = agents[0]
    insights.push({
      title: top.name + ' led spending',
      detail:
        money(top.cost) + ' · ' + Math.round((100 * top.cost!) / current.cost) + '% of this period',
      filter: { agent: top.key },
    })
    insights.push({
      title: models[0].name + ' was the top model',
      detail: money(models[0].cost) + ' in API-equivalent usage',
      filter: { model: models[0].key },
    })
    // An unusual day is measured against other days even on a monthly chart.
    const daily = monthly
      ? Object.entries(groupBy(range.daily, (r) => r.day)).map(([day, rows]) => ({
          day,
          cost: summarize(rows).cost,
        }))
      : series
    const peak = daily.reduce((a, b) => ((b.cost ?? 0) > (a.cost ?? 0) ? b : a))
    if (current.days >= 5 && peak.cost! > (current.cost / current.days) * 1.5)
      insights.push({
        title: 'Usage jumped on ' + peak.day,
        detail:
          money(peak.cost) +
          ' · ' +
          ((peak.cost! * current.days) / current.cost).toFixed(1) +
          '× the active-day average',
        filter: { from: peak.day, to: peak.day },
      })
  }
  return {
    from: f.from,
    to: f.to,
    interval: monthly ? 'month' : 'day',
    current,
    previous,
    agents,
    models,
    series,
    heat,
    insights,
    limited: range.limited,
    all: data.daily.length,
    options: {
      agents: [...new Set(data.daily.map((r) => r.agent))].sort(),
      models: [...new Set(data.daily.map((r) => r.model))].sort(),
    },
  }
}
export function csv(rows: Record<string, unknown>[], keys = Object.keys(rows[0] ?? {})) {
  const cell = (v: unknown) => {
    const s = String(v ?? '')
    return (
      '"' + (/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"'
    )
  }
  return [keys.map(cell).join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join(
    '\r\n',
  )
}
