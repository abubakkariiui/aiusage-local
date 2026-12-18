import { useEffect, useRef, useState } from 'react'
import { init, use } from 'echarts/core'
import { BarChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import {
  ArrowUpRight,
  ArrowDownRight,
  Box,
  CalendarDays,
  Coins,
  Layers,
  ArrowRight,
} from 'lucide-react'
import {
  agentName,
  compact,
  dateLabel,
  dayKey,
  shift,
  local,
  money,
  days,
  type Overview,
  type Item,
  span,
  type SeriesPoint,
  type Summary,
} from '../shared'
import { color, Mark, costLabel, exact } from './ui'
use([BarChart, GridComponent, TooltipComponent, CanvasRenderer])
export type Go = (page: string, params?: Record<string, string>) => void
function Spark({ values }: { values: number[] }) {
  const parts = Array.from(
    { length: Math.min(28, values.length) },
    (_, i) => values[Math.floor((i * values.length) / Math.min(28, values.length))],
  )
  const peak = Math.max(...parts, 0.001)
  const points = parts.map((v, i) => [(i * 94) / (parts.length - 1 || 1), 29 - (25 * v) / peak])
  const d = points.map(([x, y], i) => (i ? 'L' + x + ',' + y : 'M' + x + ',' + y)).join(' ')
  return (
    <svg viewBox="0 0 96 34" className="spark" aria-hidden>
      <path d={d + ' L94,34 H0 Z'} fill="currentColor" opacity=".09" />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeLinecap="round"
        strokeWidth="1.65"
      />
    </svg>
  )
}
function Change({ a, b }: { a: number | null; b: number | null }) {
  if (a === null || b === null) return <span>Unavailable</span>
  if (!b) return <span>{a ? 'New' : '—'}</span>
  const change = (100 * (a - b)) / b
  return (
    <span className={'change ' + (change < 0 ? 'down' : '')}>
      {change < 0 ? <ArrowDownRight /> : <ArrowUpRight />}
      {Math.abs(change).toFixed(1)}%
    </span>
  )
}
export function Metrics({ data }: { data: Overview }) {
  const { current: a, previous: b, series } = data
  const length = span(data.from, data.to)
  let count = 0
  const active = series.map((r) => (count += r.days))
  return (
    <div className="metrics">
      {(
        [
          ['cost', 'Estimated cost', Coins],
          ['tokens', 'Total tokens', Box],
          ['sessions', 'Sessions', Layers],
          ['days', 'Active days', CalendarDays],
        ] as const
      ).map(([key, title, Icon]) => {
        const value =
          key === 'cost' ? costLabel(a) : key === 'tokens' ? compact(a.tokens) : exact(a[key])
        return (
          <section
            key={key}
            className={value.length > 9 ? 'wide-value' : ''}
            title={
              key === 'cost'
                ? 'API-equivalent USD, not subscription charges'
                : key === 'tokens'
                  ? exact(a.tokens) + ' tokens'
                  : title
            }
          >
            <div className="metric-label">
              <Icon />
              {title}
            </div>
            <strong>
              {value}
              {key === 'days' && <small> / {exact(length)}</small>}
            </strong>
            <div className="comparison">
              {b ? (
                <>
                  <Change a={key === 'cost' && (a.partial || b.partial) ? null : a[key]} b={b[key]} />
                  <span>vs prior {length}d</span>
                </>
              ) : (
                <span>All time</span>
              )}
            </div>
            {series.length > 2 && (
              <Spark values={key === 'days' ? active : series.map((r) => r[key] ?? 0)} />
            )}
          </section>
        )
      })}
    </div>
  )
}
const pretty = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 10 })
function Bars({
  series,
  monthly,
  agents,
  metric,
  go,
  theme,
}: {
  series: SeriesPoint[]
  monthly: boolean
  agents: Item[]
  metric: 'cost' | 'tokens'
  go: Go
  theme: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current!
    const chart = init(node)
    const css = getComputedStyle(node)
    const muted = css.getPropertyValue('--muted'),
      border = css.getPropertyValue('--line')
    const val = (r: Summary) =>
      metric === 'tokens'
        ? exact(r.tokens)
        : r.cost === null
          ? 'Unknown'
          : '$' + pretty(r.cost) + (r.partial ? ' partial' : '')
    const tick = Math.max(1, Math.ceil(series.length / (node.clientWidth < 500 ? 5 : 10)))
    chart.setOption({
      animation: false,
      grid: { top: 12, bottom: 30, left: metric === 'cost' ? 43 : 51, right: 14 },
      tooltip: {
        trigger: 'axis',
        confine: true,
        renderMode: 'richText',
        backgroundColor: css.getPropertyValue('--raised'),
        borderColor: border,
        textStyle: { fontSize: 12, color: css.getPropertyValue('--fg') },
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(153,130,238,.09)' } },
        formatter: (params: { dataIndex: number }[]) => {
          const row = series[params[0].dataIndex]
          return [
            monthly ? row.day.slice(0, 7) : row.day,
            ...agents
              .filter((a) => row.split[a.key])
              .map((a) => a.name + '    ' + val(row.split[a.key])),
            'Total    ' + val(row),
          ].join('\n')
        },
      },
      xAxis: {
        type: 'category',
        data: series.map((r) => r.day),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: muted,
          fontSize: 11,
          margin: 15,
          interval: tick - 1,
          hideOverlap: true,
          formatter: monthly
            ? (day: string) =>
                local(day).toLocaleDateString('en-US', { month: 'short', year: '2-digit' })
            : dateLabel,
        },
      },
      yAxis: {
        type: 'value',
        splitNumber: 4,
        axisLabel: {
          color: muted,
          fontSize: 11,
          formatter: (v: number) => (metric === 'cost' ? '$' : '') + compact(v),
        },
        splitLine: { lineStyle: { color: border, type: 'dashed' } },
      },
      series: agents.map((a, i) => ({
        name: a.name,
        type: 'bar',
        stack: 'usage',
        barMaxWidth: 42,
        barCategoryGap: '32%',
        itemStyle: { color: color(a.key, i), borderRadius: i === agents.length - 1 ? [3, 3, 0, 0] : 0 },
        data: series.map((r) => r.split[a.key]?.[metric] ?? null),
      })),
    })
    chart.on('click', (evt) => {
      const { day, end } = series[evt.dataIndex]
      go('overview', { from: day, to: end, range: 'custom' })
    })
    const obs = new ResizeObserver(() => chart.resize())
    obs.observe(node)
    return () => {
      obs.disconnect()
      chart.dispose()
    }
  }, [series, agents, metric, theme, go, monthly])
  return (
    <>
      <div
        ref={ref}
        className="chart"
        role="img"
        aria-label={
          monthly
            ? 'Monthly usage by agent. Select a month to see daily usage.'
            : 'Stacked daily usage by agent. Use daily values below to inspect any day.'
        }
      />
      <details className="sr-only focus-within:not-sr-only">
        <summary>{monthly ? 'Monthly values' : 'Daily values'}</summary>
        {series.map((r) => (
          <button
            key={r.day}
            onClick={() => go('overview', { range: 'custom', from: r.day, to: r.end })}
          >
            {monthly ? r.day.slice(0, 7) : r.day} {costLabel(r)} · {exact(r.tokens)} tokens
          </button>
        ))}
      </details>
    </>
  )
}
export function Charts({ data, go, theme }: { data: Overview; go: Go; theme: string }) {
  const [chosen, setMetric] = useState<'tokens' | 'cost'>()
  const metric = chosen ?? (data.current.cost === null || data.current.partial ? 'tokens' : 'cost')
  const total = data.current[metric] ?? 0
  const agents = [...data.agents].sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1))
  const filter = (a: Item) =>
    go('overview', { agent: new URLSearchParams(location.search).get('agent') === a.key ? '' : a.key })
  let offset = 0
  return (
    <div className="charts">
      <section className="usage">
        <div className="row">
          <h2>{data.interval === 'month' ? 'Usage by month' : 'Usage over time'}</h2>
          <div className="switch">
            {(['cost', 'tokens'] as const).map((id) => (
              <button key={id} aria-pressed={metric === id} onClick={() => setMetric(id)}>
                {id === 'cost' ? 'Cost' : 'Tokens'}
              </button>
            ))}
          </div>
        </div>
        <div className="legend">
          {agents.map((a, i) => (
            <button key={a.key} onClick={() => filter(a)}>
              <i style={{ background: color(a.key, i) }} />
              {a.name}
            </button>
          ))}
        </div>
        <Bars
          series={data.series}
          monthly={data.interval === 'month'}
          metric={metric}
          agents={agents}
          go={go}
          theme={theme}
        />
      </section>
      <section className="distribution">
        <div className="row">
          <h2>By agent</h2>
          <button aria-label="View agents" onClick={() => go('agents')}>
            <ArrowRight />
          </button>
        </div>
        <div className="donut">
          <svg viewBox="0 0 140 140" aria-hidden>
            {agents.map((a, i) => {
              const pct = ((a[metric] ?? 0) / (total || 1)) * 100
              const start = offset
              offset += pct
              return (
                <circle
                  key={a.key}
                  cx="70"
                  cy="70"
                  r="60"
                  pathLength="100"
                  fill="none"
                  stroke={color(a.key, i)}
                  strokeWidth="15"
                  strokeDasharray={Math.max(0, pct - (agents.length === 1 ? 0 : 0.65)) + ' 100'}
                  strokeDashoffset={-start}
                />
              )
            })}
          </svg>
          <div>
            <strong>{metric === 'cost' ? money(data.current.cost) : compact(total)}</strong>
            <small>
              {metric === 'cost' ? (data.current.partial ? 'Known cost' : 'Total cost') : 'Tokens'}
            </small>
          </div>
        </div>
        <div className="breakdown">
          {agents.map((a, i) => (
            <button key={a.key} onClick={() => filter(a)}>
              <i style={{ background: color(a.key, i) }} />
              <Mark name={a.key} />
              {a.name}
              <small>
                {total && a[metric] != null ? (((a[metric] ?? 0) * 100) / total).toFixed(1) + '%' : '—'}
              </small>
              <b>{metric === 'cost' ? costLabel(a) : compact(a.tokens)}</b>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
export function Heatmap({ data, go }: { data: Overview; go: Go }) {
  const values = data.heat,
    end = dayKey(),
    start = shift(end, -364)
  const max = Math.max(...Object.values(values), 1)
  const dates = days(start, end),
    pad = (local(start).getDay() + 6) % 7
  return (
    <section>
      <div className="row">
        <h2>Activity</h2>
        <small>Last 365 days · tokens</small>
      </div>
      <div className="heat-scroll">
        <div className="heat">
          {dates.map((d, i) => {
            const n = values[d] || 0
            const description = d + ' · ' + exact(n) + ' tokens'
            return (
              <button
                style={{
                  gridRow: ((i + pad) % 7) + 1,
                  gridColumn: Math.floor((i + pad) / 7) + 1,
                  background: n
                    ? 'color-mix(in srgb,var(--violet) ' +
                      (22 + 78 * Math.sqrt(n / max)) +
                      '%,var(--line))'
                    : 'var(--line)',
                }}
                key={d}
                title={description}
                aria-label={description}
                onClick={() => go('overview', { from: d, to: d, range: 'custom' })}
              >
                {local(d).getDate() <= 7 && (i + pad) % 7 === 0 && (
                  <span>{dateLabel(d).split(' ')[0]}</span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
export function AgentTags({ agents }: { agents: string[] }) {
  return (
    <div className="flex gap-1 items-center">
      {agents.map((s) => (
        <Mark key={s} name={s} />
      ))}
      {agents.length === 1 && agentName(agents[0])}
    </div>
  )
}
