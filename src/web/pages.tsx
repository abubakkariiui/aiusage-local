import { useState, useEffect, useRef } from 'react'
import { ArrowRight, Download, ShieldCheck } from 'lucide-react'
import {
  agentName,
  dayKey,
  compact,
  money,
  periodStarts,
  type Limits,
  type Overview,
  type Status,
  type Summary,
} from '../shared'
import { Button, Dialog, Select, costLabel, get, when } from './ui'
import type { PrefProps } from './tables'
import type { Go } from './charts'
export type Post = (route: string, value?: unknown) => Promise<boolean>
export function Sources({ status: s }: { status: Status }) {
  return (
    <section>
      <h2>Source detection</h2>
      <dl>
        <div className="row">
          <dt>Detected</dt>
          <dd>{s.sources.join(', ') || 'No usage detected'}</dd>
        </div>
        {s.logFiles && (
          <>
            <div className="row">
              <dt>Claude Code logs</dt>
              <dd>{s.logFiles.claude}</dd>
            </div>
            <div className="row">
              <dt>Codex logs</dt>
              <dd>
                {s.logFiles.codex} total · {s.logFiles.compressed} compressed · {s.logFiles.archived}{' '}
                archived
              </dd>
            </div>
            <div className="row">
              <dt>Cline extension tasks</dt>
              <dd>{s.logFiles.cline}</dd>
            </div>
          </>
        )}
        {Object.entries(s.clientCounts ?? {}).sort().map(([client, count]) => (
          <div className="row" key={client}>
            <dt>{client}</dt>
            <dd>{count} {count === 1 ? 'session' : 'sessions'}</dd>
          </div>
        ))}
        <div className="row">
          <dt>Report timezone</dt>
          <dd>{s.timezone}</dd>
        </div>
        <div className="row">
          <dt>Last successful sync</dt>
          <dd>{when(s.synced)}</dd>
        </div>
      </dl>
      <p>
        File counts cover all dates. Live and Sessions show Desktop, VS Code and CLI when recorded.
        Search Sessions by client name. A shared session appears under each recorded client and counts once in totals.
        Remote sessions require local usage logs.
      </p>
    </section>
  )
}
export function Settings({ prefs, save, status, post }: PrefProps & { status: Status; post: Post }) {
  const [ask, set] = useState(false)
  return (
    <>
      <section>
        <h2>Preferences</h2>
        <label className="row field">
          Appearance
          <Select
            label="Appearance"
            value={prefs.theme}
            onChange={(e) => save({ ...prefs, theme: e.target.value === 'dark' ? 'dark' : 'light' })}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </Select>
        </label>
        <label className="row field">
          Watch supported directories and reconcile every minute
          <input
            type="checkbox"
            checked={prefs.watch}
            onChange={(e) => save({ ...prefs, watch: e.target.checked })}
          />
        </label>
      </section>
      <Sources status={status} />
      <section>
        <h2>
          <ShieldCheck /> Local privacy
        </h2>
        <p>
          {status.demo
            ? 'This demo lives in memory.'
            : 'Aggregates, hashed session IDs, project labels and preferences stay in your local SQLite database.'}{' '}
          No prompts or completions are saved. Offline pricing is enabled.
        </p>
        <Button className="danger" disabled={status.busy} onClick={() => set(true)}>
          Clear analytics
        </Button>
      </section>
      {ask && (
        <Dialog title="Clear cached analytics?" close={() => set(false)}>
          <p>
            Remove cached reports and project aliases. Source logs, settings and budgets are preserved.
            A refresh can rebuild your reports.
          </p>
          <div className="flex gap-2">
            <Button onClick={() => set(false)}>Cancel</Button>
            <Button
              className="danger"
              onClick={async () => {
                if (await post('clear', { confirm: true })) set(false)
              }}
            >
              Confirm clear
            </Button>
          </div>
        </Dialog>
      )}
    </>
  )
}
export type BudgetData = { limits: Limits; usage: (Summary & { name: keyof Limits; start: string })[] }
export function Budgets({ data, prefs, save, post }: PrefProps & { data: BudgetData; post: Post }) {
  const [limits, set] = useState(data.limits),
    [message, say] = useState('')
  const month = data.usage[2]
  return (
    <>
      <section>
        <h2>Spending thresholds</h2>
        <p>
          All agents · local calendar periods in USD. Weeks start Monday. Set a threshold to zero to
          disable it.
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (await post('budgets', limits)) say('Budgets saved')
          }}
        >
          {data.usage.map((u) => (
            <label className="budget" key={u.name}>
              <span className="capitalize">{u.name}</span>
              <progress
                value={u.cost ?? 0}
                max={data.limits[u.name] || Math.max(1, (u.cost || 0) * 2)}
                style={{ visibility: data.limits[u.name] ? 'visible' : 'hidden' }}
              />
              <b>{costLabel(u)}</b>
              <input
                aria-label={u.name + ' budget'}
                type="number"
                min="0"
                max="1000000000"
                step=".01"
                value={limits[u.name] || ''}
                placeholder="Off"
                onChange={(e) => {
                  say('')
                  set({ ...limits, [u.name]: Number(e.target.value) })
                }}
              />
            </label>
          ))}
          <label className="row field">
            Monthly subscription (USD)
            <input
              type="number"
              min="0"
              step=".01"
              placeholder="Optional"
              value={limits.subscription || ''}
              onChange={(e) => set({ ...limits, subscription: Number(e.target.value) })}
            />
          </label>
          {limits.subscription > 0 && (
            <p>
              {month.partial || month.cost === null
                ? 'Pricing is incomplete.'
                : costLabel(month) +
                  ' in API-equivalent usage since ' +
                  month.start +
                  ' ÷ ' +
                  money(limits.subscription) +
                  ' monthly fee = ' +
                  (month.cost / limits.subscription).toFixed(2) +
                  '×. This compares all local usage to the entered fee, not your actual bill or quota.'}
            </p>
          )}
          <Button className="primary">Save budgets</Button> <span role="status">{message}</span>
        </form>
        <label className="row field">
          Browser notifications for threshold crossings
          <input
            type="checkbox"
            checked={prefs.notifications}
            onChange={async (e) => {
              const enabled = e.target.checked
              if (
                enabled &&
                (!('Notification' in window) || (await Notification.requestPermission()) !== 'granted')
              ) {
                say('Notifications are unavailable or blocked.')
                return
              }
              await save({ ...prefs, notifications: enabled })
            }}
          />
        </label>
      </section>
    </>
  )
}
export function Insights({ data, go }: { data: Overview; go: Go }) {
  return (
    <section>
      <h2>Insights</h2>
      {data.insights.length ? (
        data.insights.map((i) => (
          <button
            key={i.title}
            className="row field w-full text-left"
            onClick={() =>
              go('overview', { ...i.filter, ...(i.filter.from ? { range: 'custom' } : {}) })
            }
          >
            <div>
              <b>{i.title}</b>
              <p>{i.detail}</p>
            </div>
            <ArrowRight />
          </button>
        ))
      ) : (
        <p>More fully priced usage is needed for comparisons.</p>
      )}
    </section>
  )
}
export function Wrapped({ version }: { version: number }) {
  const today = dayKey()
  const [period, set] = useState('month'),
    [date, choose] = useState(today.slice(0, 7))
  const [data, update] = useState<Overview>(),
    [error, fail] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const from = period === 'month' ? date + '-01' : date.slice(0, 4) + '-01-01'
  const [y, m] = date.split('-').map(Number)
  const to = dayKey(new Date(y, period === 'month' ? m : 12, 0))
  useEffect(() => {
    const controller = new AbortController()
    update(undefined)
    fail(false)
    get<Overview>('overview?from=' + from + '&to=' + to, controller.signal)
      .then(update)
      .catch(() => {
        if (!controller.signal.aborted) fail(true)
      })
    return () => controller.abort()
  }, [from, to, version])
  useEffect(() => {
    if (!data || !data.current.days || !canvas.current) return
    const ctx = canvas.current.getContext('2d')!
    const busiest = data.series.reduce((a, b) => (a.tokens >= b.tokens ? a : b))
    const agent = [...data.agents].sort((a, b) => b.tokens - a.tokens)[0]
    let streak = 0,
      best = 0
    for (const row of data.series) {
      streak = row.tokens ? streak + 1 : 0
      best = Math.max(best, streak)
    }
    ctx.fillStyle = '#15151c'
    ctx.fillRect(0, 0, 1200, 720)
    const text = (s: string, x: number, y: number, size: number, color = '#faf9ff') => {
      ctx.font = '600 ' + size + 'px "Inter Variable", sans-serif'
      ctx.fillStyle = color
      ctx.fillText(s, x, y)
    }
    text('AIUsage   /   Wrapped', 70, 90, 34, '#aa91ff')
    text(period === 'month' ? date : date.slice(0, 4), 920, 90, 34)
    text(compact(data.current.tokens) + ' tokens', 70, 230, 84)
    text(
      data.current.days + ' active days    ·    ' + costLabel(data.current) + ' API equivalent',
      75,
      296,
      32,
      '#cfccd9',
    )
    data.series.forEach((r, i) => {
      const h = (r.tokens / busiest.tokens) * 160
      ctx.fillStyle = r === busiest ? '#53d3be' : '#9974ff'
      ctx.fillRect(
        75 + (1050 * i) / data.series.length,
        510 - h,
        Math.max(1, (1050 / data.series.length) * 0.78),
        h,
      )
    })
    ;[
      ['Top agent', agentName(agent.key)],
      ['Busiest day', busiest.day],
      ['Best streak', best + ' days'],
    ].forEach(([k, v], i) => {
      text(k, 75 + 365 * i, 600, 24, '#aaa7bb')
      text(v, 75 + 365 * i, 655, 36)
    })
  }, [data, date, period])
  return (
    <section>
      <div className="row">
        <h2>Wrapped</h2>
        <div className="flex gap-2">
          <Select label="Period" value={period} onChange={(e) => set(e.target.value)}>
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </Select>
          <input
            aria-label="Choose month"
            type="month"
            value={date}
            max={periodStarts().monthly.slice(0, 7)}
            onChange={(e) => {
              if (e.target.value) choose(e.target.value)
            }}
          />
        </div>
      </div>
      <p>
        Preview for the whole period, ranked by tokens. Generated locally without project names, paths
        or session identifiers.
      </p>
      {data?.current.days ? (
        <>
          <canvas ref={canvas} width="1200" height="720" className="preview" />
          <Button
            className="primary"
            onClick={() => {
              const a = document.createElement('a')
              a.download = 'aiusage-wrapped.png'
              a.href = canvas.current!.toDataURL()
              a.click()
            }}
          >
            <Download />
            Save PNG
          </Button>
        </>
      ) : (
        <p>
          {error
            ? 'Unable to load this period.'
            : data
              ? 'No usage this period.'
              : 'Preparing preview…'}
        </p>
      )}
    </section>
  )
}
