import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowDownUp,
  Check,
  Copy,
  Folder,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import {
  compact,
  dateLabel,
  dayKey,
  agentName,
  type Listing,
  type Item,
  type Group,
  type Preferences,
  type QueryFilter,
} from '../shared'
import { Button, Dialog, Mark, ModelMark, exact, costLabel, get, encode, when, cache } from './ui'
import { AgentTags, type Go } from './charts'
export type PrefProps = { prefs: Preferences; save: (p: Preferences) => Promise<boolean> }
type TableProps = PrefProps & {
  group: Group
  small?: boolean
  live?: boolean
  filter: QueryFilter
  go: Go
  version: number
  params: URLSearchParams
}
function Detail({
  item,
  group,
  prefs,
  save,
  close,
  go,
}: { item: Item; group: Group; go: Go; close: () => void } & PrefProps) {
  const [copied, setCopied] = useState(false)
  const [alias, setAlias] = useState(prefs.aliases[item.key] ?? '')
  const [error, setError] = useState('')
  return (
    <Dialog kind="drawer" close={close} title={item.name}>
      <Button
        onClick={() =>
          navigator.clipboard.writeText(item.key).then(
            () => setCopied(true),
            () => setError('Clipboard unavailable'),
          )
        }
      >
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : item.key}
      </Button>
      {group === 'projects' && item.key !== 'unknown' && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (await save({ ...prefs, aliases: { ...prefs.aliases, [item.key]: alias.trim() } }))
              close()
            else setError('Use a label without slashes, up to 64 characters.')
          }}
        >
          <label>
            Local project alias
            <input
              maxLength={64}
              placeholder="Project label"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
          <Button>Save alias</Button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {item.fullSession && (
        <>
          <h3>Full session</h3>
          <p>
            {exact(item.fullSession.tokens)} tokens · {costLabel(item.fullSession)}
          </p>
          <p>Active on {item.fullSession.dates.join(', ')}</p>
          <h3>Selected dates</h3>
        </>
      )}
      <dl>
        {Object.entries({
          'API-equivalent cost': costLabel(item),
          'Total tokens': exact(item.tokens),
          Input: exact(item.input),
          Output: exact(item.output),
          'Cache reads': exact(item.read),
          'Cache writes': exact(item.write),
          'Cache utilization': cache(item),
          Sessions: item.sessions,
          Agents: item.agents.map(agentName).join(', '),
          ...(item.clients?.length ? { Client: item.clients.join(', ') } : {}),
          Models: item.mix.join(', '),
          'Last activity': when(item.last),
        }).map(([k, v]) => (
          <div className="row" key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <h3>Model mix</h3>
      <dl>
        {item.breakdown.map((m) => (
          <div className="row" key={m.name}>
            <dt className="flex items-center gap-2">
              <ModelMark name={m.name} />
              {m.name}
            </dt>
            <dd>
              {exact(m.tokens)} tokens · {costLabel(m)}
            </dd>
          </div>
        ))}
      </dl>
      <h3>Observed session dates</h3>
      <div className="flex flex-wrap gap-2 my-3">
        {item.dates.map((day) => (
          <Button
            key={day}
            onClick={() => {
              close()
              go('overview', {
                range: 'custom',
                from: day,
                to: day,
                ...(group === 'models'
                  ? { model: item.key }
                  : group === 'agents'
                    ? { agent: item.key }
                    : {}),
              })
            }}
          >
            {day}
          </Button>
        ))}
        {!item.dates.length && 'No dated sessions'}
      </div>
      <p>Cache utilization is the share of input including cache reads and writes served from cache.</p>
    </Dialog>
  )
}
export function Table({ group, small, live, filter, go, params, version, ...prefs }: TableProps) {
  const q = small || live ? '' : params.get('q') || ''
  const sort = small ? 'cost' : live ? 'last' : params.get('sort') || 'cost'
  const order = small || live ? 'desc' : params.get('order') || 'desc'
  const page = small || live ? 1 : Number(params.get('page')) || 1
  const [selected, select] = useState<Item>()
  const path = group + '?' + encode({ ...filter, sort, order, q, page, size: small ? 5 : 15 })
  const [listing, set] = useState<{ path: string; rows: Listing }>()
  const result = listing?.path === path ? listing.rows : undefined
  const [failed, fail] = useState(false)
  useEffect(() => {
    const ctl = new AbortController()
    fail(false)
    get<Listing>(path, ctl.signal)
      .then((rows) => set({ path, rows }))
      .catch(() => {
        if (!ctl.signal.aborted) fail(true)
      })
    return () => ctl.abort()
  }, [path, version])
  const head = (title: string, key: string) => (
    <th aria-sort={sort === key ? (order === 'asc' ? 'ascending' : 'descending') : undefined}>
      {small || live ? (
        title
      ) : (
        <button
          onClick={() =>
            go(group, { sort: key, order: sort === key && order === 'desc' ? 'asc' : 'desc', page: '1' })
          }
        >
          {title}
          <ArrowDownUp size={12} />
        </button>
      )}
    </th>
  )
  const period =
    group !== 'sessions' || filter.range === 'all'
      ? ''
      : filter.from !== filter.to
        ? 'selected dates'
        : filter.from === dayKey()
          ? 'Today'
          : dateLabel(filter.from)
  const paired = group === 'projects' || group === 'sessions'
  return (
    <section className="table-card">
      <div className="row table-title">
        <h2>
          {small
            ? 'Top projects'
            : live
              ? 'Latest session activity'
              : group[0].toUpperCase() + group.slice(1)}
        </h2>
        {small || live ? (
          <button className="link" onClick={() => go(group, live ? { sort: 'last' } : {})}>
            View all <ArrowRight />
          </button>
        ) : (
          <label className="search">
            <Search />
            <input
              aria-label={'Search ' + group}
              placeholder={group === 'sessions' ? 'Search sessions or clients' : 'Search ' + group}
              value={q}
              maxLength={96}
              onChange={(e) => go(group, { q: e.target.value, page: '1' })}
            />
          </label>
        )}
      </div>
      {failed ? (
        <p className="pad" role="alert">
          Unable to load rows. Check the filters and connection.
        </p>
      ) : !result ? (
        <p className="pad">Loading…</p>
      ) : !result.count ? (
        <p className="pad">No matching {group} in this period.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {head(group.slice(0, -1), 'name')}
                <th>{group === 'agents' ? 'Models' : 'Agents'}</th>
                {group === 'sessions' ? <th>Project</th> : head('Sessions', 'sessions')}
                {head(period ? 'Tokens · ' + period : 'Tokens', 'tokens')}
                {!paired && (
                  <th title="Cache read tokens / (input + cache reads + cache writes)">Cache hit</th>
                )}
                {head(period ? 'Cost · ' + period : 'Cost', 'cost')}
                {paired && head('Last active', 'last')}
                <th />
              </tr>
            </thead>
            <tbody>
              {result.items.map((item) => (
                <tr key={item.key} onClick={() => select(item)}>
                  <td>
                    <button onClick={() => select(item)}>
                      {group === 'projects' ? (
                        <Folder className="folder" />
                      ) : group === 'agents' ? (
                        <Mark name={item.key} />
                      ) : group === 'models' ? (
                        <ModelMark name={item.key} />
                      ) : null}
                      <span className={group === 'sessions' ? 'mono' : ''}>{item.name}</span>
                    </button>
                  </td>
                  <td>
                    {group === 'agents' ? item.mix.length : <AgentTags agents={item.agents} />}
                    {group === 'sessions' && item.clients?.length ? (
                      <small className="block muted">{item.clients.join(', ')}</small>
                    ) : null}
                  </td>
                  <td>{group === 'sessions' ? item.project : item.sessions}</td>
                  <td title={exact(item.tokens)}>
                    {compact(item.tokens)}
                    {item.fullSession && (
                      <small className="block muted">Full session · {compact(item.fullSession.tokens)}</small>
                    )}
                  </td>
                  {!paired && <td>{cache(item)}</td>}
                  <td className="strong">
                    {costLabel(item)}
                    {item.fullSession && (
                      <small className="block muted">Full session · {costLabel(item.fullSession)}</small>
                    )}
                  </td>
                  {paired && <td className="muted">{when(item.last)}</td>}
                  <td>
                    <ChevronRight size={14} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result && result.overlap.length > 0 && (
        <div className="pad">
          <h3>Also active during this period</h3>
          <p>Open the full session date range to inspect its totals.</p>
          {result.overlap.map((r) => (
            <button
              className="row field w-full"
              key={r.id}
              onClick={() =>
                go('sessions', { range: 'custom', from: r.dates[0], to: r.dates.at(-1)!, q: r.id })
              }
            >
              <span className="mono">{r.id}</span>
              <span>{r.name}</span>
              <ArrowRight />
            </button>
          ))}
        </div>
      )}
      {result && result.limited > 0 && (
        <p className="pad">
          {result.undated > 0 && (
            <span>{result.undated} undated sessions appear only in All time. </span>
          )}
          {result.limited > result.undated && (
            <span>Some multi-day sessions have no breakdown for the selected dates.</span>
          )}
        </p>
      )}
      {!small && !live && result && result.count > 15 && (
        <div className="row pad">
          <small>
            {result.count} results · Page {page} of {Math.ceil(result.count / 15)}
          </small>
          <div className="flex gap-2">
            <Button
              disabled={page <= 1}
              aria-label="Previous page"
              onClick={() => go(group, { page: String(page - 1) })}
            >
              <ChevronLeft />
            </Button>
            <Button
              aria-label="Next page"
              disabled={page * 15 >= result.count}
              onClick={() => go(group, { page: String(page + 1) })}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      )}
      {selected && (
        <Detail {...prefs} item={selected} go={go} group={group} close={() => select(undefined)} />
      )}
    </section>
  )
}
