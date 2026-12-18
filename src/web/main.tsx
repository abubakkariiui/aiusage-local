import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig, motion } from 'motion/react'
import {
  LayoutDashboard,
  Radio,
  Folder,
  Layers,
  Bot,
  Boxes,
  Wallet,
  Lightbulb,
  Gift,
  Settings2,
  Search,
  PanelLeft,
  Sun,
  Moon,
  Download,
  RefreshCw,
  CalendarDays,
  ChevronDown,
  ShieldCheck,
  Menu,
  ArrowRight,
} from 'lucide-react'
import {
  dayKey,
  dateLabel,
  shift,
  span,
  agentName,
  type Overview,
  type Preferences,
  type Status,
  type Group,
  type QueryFilter,
} from '../shared'
import { Button, Dialog, ModelMark, Select, get, encode, when, exact } from './ui'
import { Charts, Heatmap, Metrics, type Go } from './charts'
import { Table } from './tables'
import { type BudgetData, type Post, Settings, Sources, Budgets, Insights, Wrapped } from './pages'
import './style.css'
const navigation = [
  ['overview', 'Overview', LayoutDashboard],
  ['live', 'Live', Radio],
  ['projects', 'Projects', Folder],
  ['sessions', 'Sessions', Layers],
  ['agents', 'Agents', Bot],
  ['models', 'Models', Boxes],
  ['budgets', 'Budgets', Wallet],
  ['insights', 'Insights', Lightbulb],
  ['wrapped', 'Wrapped', Gift],
  ['settings', 'Settings', Settings2],
] as const
const isGroup = (page: string): page is Group =>
  ['agents', 'models', 'sessions', 'projects'].includes(page)
const initial: Preferences = { theme: 'dark', watch: true, notifications: false, aliases: {} }
function IndexProgress({ progress, offline }: { progress: Status['progress']; offline: boolean }) {
  const { checked = 0, total = 0, stage = 'Finding local logs' } = progress ?? {}
  const percent = total ? Math.floor(checked * 100 / total) : 0
  return (
    <section className="empty">
      <div className="index-progress">
        <h2 role="status">{offline ? 'Waiting for the local server…' : stage}</h2>
        <progress aria-label="Local log files checked" value={checked} max={total || 1} />
        <div>
          <span>{total ? checked.toLocaleString() + ' of ' + total.toLocaleString() + ' log files checked' : 'Indexing local usage'}</span>
          <strong>{percent}%</strong>
        </div>
      </div>
    </section>
  )
}

function App() {
  const [url, setUrl] = useState(location.href)
  const [status, update] = useState<Status>(),
    [prefs, preferences] = useState(initial),
    [budget, limits] = useState<BudgetData>()
  const [modal, show] = useState(''),
    [collapsed, collapse] = useState(false),
    [search, find] = useState('')
  const [data, report] = useState<Overview>(),
    [offline, disconnect] = useState(false),
    [error, fail] = useState('')
  const [today, setDay] = useState(dayKey())
  const [clockTime, tick] = useState(Date.now())
  const [alert, notify] = useState('')
  const lastAlert = useRef('')
  const current = new URL(url),
    params = current.searchParams,
    page = current.pathname.slice(1) || 'overview'
  const title = navigation.find(([p]) => p === page)?.[1] ?? 'Overview'
  const range = ['1', '7', '30', '90', 'all', 'custom'].includes(params.get('range') || '')
      ? params.get('range')!
      : '30',
    custom = range === 'custom',
    allTime = range === 'all'
  const from = allTime
      ? (data?.from ?? today)
      : custom && /^\d{4}-\d{2}-\d{2}$/.test(params.get('from') || '')
        ? params.get('from')!
        : shift(today, custom ? 0 : 1 - Number(range)),
    to = allTime
      ? (data?.to ?? today)
      : custom && /^\d{4}-\d{2}-\d{2}$/.test(params.get('to') || '')
        ? params.get('to')!
        : today
  const showYear = from.slice(0, 4) !== to.slice(0, 4) || to.slice(0, 4) !== today.slice(0, 4)
  const labelDate = (day: string) => dateLabel(day) + (showYear ? ', ' + day.slice(0, 4) : '')
  const periodLabel = labelDate(from) + (to !== from ? ' – ' + labelDate(to) : '')
  const agent = params.get('agent') || '',
    model = params.get('model') || ''
  const filter: QueryFilter = allTime ? { agent, model, range: 'all' } : { agent, model, from, to }
  const query = encode(filter)
  const [dates, setDates] = useState({ from, to })
  const go: Go = useCallback((dest, changes = {}) => {
    const next = new URL(location.href)
    const replace = Object.hasOwn(changes, 'q') && next.pathname === '/' + dest
    if (next.pathname !== '/' + dest || ['agent', 'model', 'range'].some((k) => k in changes))
      for (const key of ['sort', 'order', 'q', 'page']) next.searchParams.delete(key)
    next.pathname = '/' + dest
    for (const [k, v] of Object.entries(changes))
      if (v) next.searchParams.set(k, v)
      else next.searchParams.delete(k)
    if (changes.range && changes.range !== 'custom') {
      next.searchParams.delete('from')
      next.searchParams.delete('to')
    }
    if (!replace && next.href !== location.href) window.scrollTo(0, 0)
    history[replace ? 'replaceState' : 'pushState'](null, '', next)
    setUrl(next.href)
    show('')
    find('')
    fail('')
  }, [])
  const close = () => {
    show('')
    find('')
  }
  useEffect(() => {
    const pop = () => {
      setUrl(location.href)
      show('')
    }
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show('search')
      }
    }
    window.addEventListener('popstate', pop)
    window.addEventListener('keydown', key)
    const clock = setInterval(() => {
      setDay(dayKey())
      tick(Date.now())
    }, 15000)
    const stream = new EventSource('/api/events')
    stream.addEventListener('progress', (event) => {
      const progress: Status['progress'] = JSON.parse(event.data)
      update(current => current?.busy ? { ...current, progress } : current)
    })
    let seq = 0
    stream.onmessage = async () => {
      const request = ++seq
      try {
        const [s, p, b] = await Promise.all([
          get<Status>('status'),
          get<Preferences>('preferences'),
          get<BudgetData>('budgets'),
        ])
        if (request !== seq) return
        update(s)
        preferences(p)
        limits(b)
        disconnect(false)
        const key = s.csrf + '-' + s.version
        if (
          s.alerts.length &&
          lastAlert.current !== key &&
          sessionStorage.getItem('lastAlert') !== key
        ) {
          sessionStorage.setItem('lastAlert', key)
          lastAlert.current = key
          const message = 'Budget reached · ' + s.alerts.join(', ')
          notify(message)
          if (p.notifications && 'Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification('AIUsage', { body: message, tag: key })
            } catch {
              notify(message + ' · Browser notifications unavailable')
            }
          }
        }
      } catch {
        disconnect(true)
      }
    }
    stream.onerror = () => disconnect(true)
    return () => {
      stream.close()
      clearInterval(clock)
      window.removeEventListener('popstate', pop)
      window.removeEventListener('keydown', key)
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme
  }, [prefs.theme])
  useEffect(() => {
    document.title = title + ' · AIUsage'
  }, [title])
  useEffect(() => {
    const ctl = new AbortController()
    get<Overview>('overview?' + query, ctl.signal)
      .then((d) => {
        report(d)
        fail('')
      })
      .catch(() => {
        if (!ctl.signal.aborted) fail('Report unavailable. Check the selected dates and connection.')
      })
    return () => ctl.abort()
  }, [query, status?.version, status?.csrf])
  const post: Post = async (route, value = {}) => {
    try {
      const res = await fetch('/api/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AIUsage-Token': status?.csrf ?? '' },
        body: JSON.stringify(value),
      })
      if (res.ok) {
        fail('')
        return true
      }
    } catch {
      disconnect(true)
    }
    fail('Could not save changes. Check your connection and input.')
    return false
  }
  const save = (p: Preferences) => post('preferences', p)
  const shared = { prefs, go, save, params, version: status?.version ?? 0, filter }
  const filters = !['settings', 'budgets', 'wrapped'].includes(page)
  const exportQuery = encode({
    ...filter,
    group: isGroup(page) ? page : page === 'live' ? 'sessions' : 'daily',
    q: params.get('q') ?? '',
    sort: params.get('sort') ?? (page === 'live' ? 'last' : ''),
    order: params.get('order') ?? '',
  })
  const unpriced = data?.models.filter(
    m => m.partial || (m.cost === null && m.key !== 'Unattributed'),
  ) ?? []
  const nav = (command = false) =>
    navigation
      .filter(([, label]) => !command || label.toLowerCase().includes(search.toLowerCase()))
      .map(([key, label, Icon]) => (
        <div key={key} className={'nav-' + key}>
          {!command && ['projects', 'budgets'].includes(key) && (
            <div className="nav-label">{key === 'projects' ? 'Explore' : 'Tools'}</div>
          )}
          <button
            aria-label={label}
            title={label}
            className="nav-link"
            aria-current={key === page ? 'page' : undefined}
            onClick={() => go(key)}
          >
            <Icon />
            <span>{label}</span>
            {command && <ArrowRight className="ml-auto" />}
          </button>
        </div>
      ))
  return (
    <MotionConfig reducedMotion="user">
      <div className={'app ' + (collapsed ? 'collapsed' : '')}>
        <aside>
          <div className="brand">
            <img src="/mark.svg" alt="" />
            <span>AIUsage</span>
          </div>
          <button className="command" aria-label="Search pages" onClick={() => show('search')}>
            <Search />
            <span>Search</span>
            <kbd>Ctrl K</kbd>
          </button>
          <nav>{nav()}</nav>
          <div className="private">
            <ShieldCheck />
            <span>Local only</span>
          </div>
        </aside>
        <main>
          <header>
            <div className="flex items-center gap-3">
              <button
                className="desktop"
                aria-label="Collapse navigation"
                onClick={() => collapse(!collapsed)}
              >
                <PanelLeft />
              </button>
              <button className="mobile" aria-label="Open navigation" onClick={() => show('menu')}>
                <Menu />
              </button>
              <span className="divider" />
              <h1>{title}</h1>
              {status?.demo && <span className="badge">Demo</span>}
            </div>
            <div className="tools">
              <span
                className={'sync ' + (offline || status?.error ? 'warn' : '')}
                title={'Last successful sync · ' + when(status?.synced || '')}
              >
                <i />
                {offline
                  ? 'Disconnected'
                  : status?.error
                    ? 'Sync failed'
                    : status?.busy
                      ? 'Syncing…'
                      : status?.synced
                        ? 'Synced ' +
                          new Date(status.synced).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : 'Waiting'}
              </span>
              <button
                disabled={!status || status.busy || offline}
                aria-label="Refresh"
                title="Refresh"
                onClick={() => post('refresh')}
              >
                <RefreshCw className={status?.busy ? 'animate-spin' : ''} />
              </button>
              <button
                aria-label="Toggle theme"
                title="Toggle theme"
                onClick={() => save({ ...prefs, theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
              >
                {prefs.theme === 'dark' ? <Sun /> : <Moon />}
              </button>
              {filters && (
                <Button asChild>
                  <a aria-label="Export CSV" href={'/api/exports?' + exportQuery} download>
                    <Download />
                    <span>Export</span>
                  </a>
                </Button>
              )}
            </div>
          </header>
          <motion.div
            className="content"
            key={page}
            initial={{ opacity: 0.7, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16 }}
          >
            {filters && (
              <div className="filters row">
                <div className="filter-group">
                  <div className="switch">
                    {['1', '7', '30', '90', 'all'].map((r) => (
                      <button key={r} onClick={() => go(page, { range: r })} aria-pressed={r === range}>
                        {r === '1' ? 'Today' : r === 'all' ? 'All time' : r + 'D'}
                      </button>
                    ))}
                  </div>
                  <Button
                    aria-label="Custom range"
                    title={periodLabel}
                    onClick={() => {
                      setDates({ from, to })
                      show('dates')
                    }}
                  >
                    <CalendarDays />
                    <span className="period-label">{periodLabel}</span>
                    <ChevronDown size={14} />
                  </Button>
                </div>
                <div className="filter-group">
                  <Select
                    label="Agent"
                    value={agent}
                    onChange={(e) => go(page, { agent: e.target.value, model: '' })}
                  >
                    <option value="">All agents</option>
                    {data?.options.agents.map((a) => (
                      <option value={a} key={a}>
                        {agentName(a)}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Model"
                    value={model}
                    onChange={(e) => go(page, { model: e.target.value })}
                  >
                    <option value="">All models</option>
                    {data?.options.models.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </Select>
                </div>
              </div>
            )}
            {status?.synced &&
              !offline &&
              !status.error &&
              !status.demo &&
              clockTime - Date.parse(status.synced) > 20 * 60000 && (
                <div className="notice row">
                  Saved report · Last sync {when(status.synced)}
                  <button onClick={() => post('refresh')}>Refresh now</button>
                </div>
              )}
            {offline && (
              <div className="notice" role="alert">
                Disconnected · Showing the last report. Reconnecting automatically…
              </div>
            )}
            {(error || status?.error) && (
              <div className="notice" role="alert">
                {error || status?.error} {status?.synced && 'Last sync ' + when(status.synced)}
              </div>
            )}
            {status?.warning && !status.error && (
              <div className="notice" role="status">
                {status.warning}
              </div>
            )}
            {alert && (
              <div className="notice row" role="status">
                {alert}
                <button onClick={() => notify('')}>Dismiss</button>
              </div>
            )}
            {status?.provider && (
              <div className="notice">Provider scope · {agentName(status.provider)}</div>
            )}
            {filters && data && data.current.unattributedTokens > 0 && (
              <div className="notice">
                {exact(data.current.unattributedTokens)} tokens included in the reported total have no
                model breakdown. They appear as Unattributed with no separate charge.
              </div>
            )}
            {filters && unpriced.length > 0 && (
              <details className="notice">
                <summary className="cursor-pointer">
                  Missing prices for {unpriced.length} {unpriced.length === 1 ? 'model' : 'models'}.
                  {' '}Tokens are included. Costs show known amounts only.
                </summary>
                <p>{unpriced.map(m => m.name).join(', ')}</p>
              </details>
            )}
            {error && !data ? (
              <section className="empty">
                <Button onClick={() => go('overview', { range: '30', agent: '', model: '' })}>
                  Reset filters
                </Button>
              </section>
            ) : !data || !status || !budget || (status.busy && (!status.synced || !data.all)) ? (
              <IndexProgress progress={status?.progress} offline={offline} />
            ) : page === 'settings' ? (
              <Settings {...shared} status={status} post={post} />
            ) : page === 'budgets' ? (
              <Budgets {...shared} data={budget} post={post} />
            ) : page === 'wrapped' ? (
              <Wrapped version={status.version} />
            ) : !data.all ? (
              <section className="empty">
                <Folder />
                <h2>
                  {status.error
                    ? 'Could not load usage'
                    : status.warning
                      ? 'No readable usage yet'
                      : 'No usage detected'}
                </h2>
                <p>
                  Check Settings for log counts. For VS Code, run AIUsage in the environment where the
                  extension runs. Check your CLAUDE_CONFIG_DIR and CODEX_HOME overrides.
                </p>
                <Button onClick={() => post('refresh')}>Rescan</Button>
                <p>Try an isolated demo in another terminal</p>
                <code>aiusage --demo</code>
              </section>
            ) : page === 'overview' ? (
              <>
                <Metrics data={data} />
                {!data.current.days ? (
                  <section className="empty">
                    <h2>No usage in this range</h2>
                    <Button onClick={() => go(page, { range: '30', agent: '', model: '' })}>
                      Reset filters
                    </Button>
                  </section>
                ) : (
                  <>
                    <Charts data={data} go={go} theme={prefs.theme} />
                    {!allTime && from === to && (
                      <section>
                        <h2>Model contributions · {dateLabel(from)}</h2>
                        <div className="flex flex-wrap gap-2 mt-4">
                          {data.models.map((m) => (
                            <Button key={m.key} onClick={() => go('sessions', { model: m.key })}>
                              <ModelMark name={m.key} />
                              {m.name} · {exact(m.tokens)} tokens <ArrowRight />
                            </Button>
                          ))}
                        </div>
                      </section>
                    )}
                    <Table
                      key={!allTime && from === to ? 'sessions' : 'projects'}
                      group={!allTime && from === to ? 'sessions' : 'projects'}
                      small
                      {...shared}
                    />
                  </>
                )}
                <Heatmap data={data} go={go} />
              </>
            ) : page === 'live' ? (
              <>
                <section>
                  <h2>{status.busy ? 'Syncing' : 'Last sync · ' + when(status.synced)}</h2>
                  <p>
                    {status.delta === null
                      ? 'No previous snapshot.'
                      : (status.delta >= 0 ? '+' : '') +
                        exact(status.delta) +
                        ' tokens since the previous sync across all dates.'}{' '}
                    {prefs.watch ? 'Automatic refresh enabled.' : 'Manual refresh only.'}
                  </p>
                </section>
                <Table group="sessions" live {...shared} />
              </>
            ) : page === 'insights' ? (
              <Insights data={data} go={go} />
            ) : isGroup(page) ? (
              <>
                <Table {...shared} group={page} />
                {(page === 'agents' || page === 'models') && <Sources status={status} />}
              </>
            ) : null}
            {filters && data?.all ? (
              <footer>
                API-equivalent USD · {data.current.stored} stored and {data.current.estimates} estimated
                model entries · Excludes subscription charges and quota · {status?.timezone}
              </footer>
            ) : null}
          </motion.div>
        </main>
        {modal === 'dates' && (
          <Dialog title="Custom date range" close={close}>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                go(page, { range: 'custom', ...dates })
              }}
            >
              <label>
                From
                <input
                  type="date"
                  required
                  value={dates.from}
                  onChange={(e) => setDates({ ...dates, from: e.target.value })}
                />
              </label>
              <label>
                To
                <input
                  type="date"
                  required
                  value={dates.to}
                  onChange={(e) => setDates({ ...dates, to: e.target.value })}
                />
              </label>
              {span(dates.from, dates.to) > 1096 && (
                <p>Custom ranges support up to 1,096 days. Use All time for your full history.</p>
              )}
              <Button
                className="primary"
                disabled={!(span(dates.from, dates.to) > 0 && span(dates.from, dates.to) <= 1096)}
              >
                Apply range
              </Button>
            </form>
          </Dialog>
        )}
        {modal === 'menu' && (
          <Dialog kind="menu" close={close} title="AIUsage">
            {nav()}
          </Dialog>
        )}
        {modal === 'search' && (
          <Dialog title="Go to page" close={close}>
            <input
              className="w-full mb-3"
              autoFocus
              placeholder="Search pages…"
              aria-label="Search pages"
              value={search}
              onChange={(e) => find(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const hit = navigation.find(([, s]) => s.toLowerCase().includes(search.toLowerCase()))
                  if (hit) go(hit[0])
                }
              }}
            />
            {nav(true)}
            {!nav(true).length && <p>No matching pages</p>}
          </Dialog>
        )}
      </div>
    </MotionConfig>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
