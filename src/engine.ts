import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import chokidar, { type FSWatcher } from 'chokidar'
import { Store, empty } from './database.js'
import { Scanner, sources } from './sources.js'
import { aggregate, events, identities, SourceError } from './adapter.js'
import { prices } from './pricing.js'
import { demo } from './demo.js'
import {
  agentName,
  dayKey,
  periodStarts,
  type Snapshot,
  type Filter,
  type Status,
  type Limits,
  type Preferences,
} from './shared.js'
import { slice, summarize } from './analytics.js'
export class Engine extends EventEmitter {
  scanner: Scanner
  readonly signal = new AbortController()
  readonly store: Store
  data: Snapshot
  status: Status
  private running?: Promise<void>
  private again = false
  private watcher?: FSWatcher
  private timer?: NodeJS.Timeout
  private pending?: NodeJS.Timeout
  private lastRun = 0
  private lastFull = 0
  private needsIndex: boolean
  constructor(isDemo: boolean, provider = '', store = new Store(isDemo)) {
    super()
    this.store = store
    this.scanner = new Scanner(store)
    this.data = store.get('snapshot', empty())
    // Reports saved before the event index lack per-day session costs.
    // Keep the snapshot for recovery if the first scan fails.
    this.needsIndex = this.data.daily.length > 0 && !store.hasEvents()
    this.status = {
      demo: isDemo,
      provider,
      busy: false,
      error: '',
      warning: store.get('warning', ''),
      synced: store.get('synced', ''),
      version: 0,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      sources: this.data.sources,
      csrf: randomUUID(),
      delta: null,
      alerts: [],
    }
  }
  get scope() {
    if (this.needsIndex && this.status.busy) return empty()
    const agent = this.status.provider
    return !agent
      ? this.data
      : {
          ...this.data,
          daily: this.data.daily.filter((r) => r.agent === agent),
          sessions: this.data.sessions.filter((r) => r.agent === agent),
        }
  }
  async forRange(f: Filter): Promise<Snapshot> {
    const data = this.scope
    if (f.range === 'all' || this.status.demo) return data
    const { overlap } = slice(data, { from: f.from, to: f.to })
    if (!overlap.length) return data
    const bounded = aggregate(
      this.store.range(f.from, f.to),
      new Map(data.sessions.map((s) => [s.id, s])),
    )
    const ids = new Set(overlap.map((r) => r.id))
    const scoped = bounded.sessions.filter((r) => ids.has(r.id))

    const replaced = new Set(scoped.map((r) => r.id))
    return {
      ...data,
      sessions: [...data.sessions.filter((r) => !replaced.has(r.id)), ...scoped],
    }
  }
  emitUpdate() {
    this.status.version++
    this.emit('change', this.status.version)
  }
  budget() {
    const usage = Object.entries(periodStarts()).map(([name, start]) => ({
      name,
      start,
      ...summarize(this.data.daily.filter((r) => r.day >= start && r.day <= dayKey())),
    }))
    return { limits: this.store.limits, usage }
  }
  check() {
    const { limits, usage } = this.budget()
    const sent = this.store.get<Record<string, string>>('sent', {})
    const alerts: string[] = []
    for (const u of usage) {
      const cap = limits[u.name as keyof Limits]
      if (cap && u.cost !== null && u.cost >= cap && sent[u.name] !== u.start) {
        alerts.push(u.name)
        sent[u.name] = u.start
      }
    }
    this.store.save({ sent })
    this.status.alerts = alerts
  }
  limits(limits: Limits) {
    this.store.save({ limits })
    this.check()
    this.emitUpdate()
  }
  preferences(prefs: Preferences) {
    this.store.save({ prefs })
    this.status.alerts = []
    this.emitUpdate()
  }
  clear() {
    if (this.status.busy) throw new Error()
    this.scanner = new Scanner(this.store)
    this.store.save(
      {
        snapshot: empty(),
        warning: '',
        synced: '',
        sent: {},
        prefs: { ...this.store.prefs, aliases: {} },
      },
      [],
      new Map(),
    )
    this.data = empty()
    Object.assign(this.status, {
      logFiles: undefined,
      clientCounts: undefined,
      synced: '',
      error: '',
      warning: '',
      delta: null,
      sources: [],
      alerts: [],
    })
    this.emitUpdate()
  }
  refresh(force = true): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      do {
        this.again = false
        await this.run(force)
        force = true
      } while (this.again && !this.signal.signal.aborted)
    })().finally(() => {
      this.running = undefined
    })
    return this.running
  }
  private async run(force: boolean) {
    const s = this.status,
      signal = this.signal.signal
    try {
      s.alerts = []
      if (force) {
        s.busy = true
        this.emitUpdate()
      }
      let lastProgress = 0
      const report = (progress: NonNullable<Status['progress']>) => {
        if (!s.busy) return
        const now = Date.now()
        if (s.progress?.stage === progress.stage && now - lastProgress < 120) return
        lastProgress = now
        s.progress = progress
        this.emit('progress', progress)
      }
      const scan = s.demo ? undefined : await this.scanner.scan(signal, process.env, report)
      s.logFiles = scan?.logFiles
      const full = force || Date.now() - this.lastFull >= 15 * 60 * 1000 || !!s.error
      if (!full && scan && scan.signature === this.scanner.signature) return
      if (!s.busy) {
        s.busy = true
        this.emitUpdate()
      }
      if (s.progress) {
        report({ ...s.progress, stage: 'Building your dashboard' })
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      this.lastRun = Date.now()
      const indexed = scan ? [...events(scan.meta, prices(this.store.pricingFile))] : []
      const data = scan ? aggregate(indexed, identities(scan.meta)) : demo()
      if (full) this.lastFull = Date.now()
      signal.throwIfAborted()
      const skipped = scan?.skipped ?? 0
      if (skipped && !data.daily.length && this.data.daily.length) {
        throw new SourceError(
          'Malformed or unfinished logs returned no usable data. Keeping the previous report.',
        )
      }
      const warning = skipped
        ? `Skipped ${skipped} malformed or unfinished log ${skipped === 1 ? 'line' : 'lines'}. Usage may be incomplete.`
        : ''
      const synced = new Date().toISOString()
      const old = s.synced && !this.needsIndex ? summarize(this.scope.daily).tokens : null
      this.store.save({ snapshot: data, synced, warning }, indexed, this.scanner.index())
      this.needsIndex = false
      this.data = data
      if (scan) this.scanner.commit(scan.signature)
      const clients = new Map<string, Set<string>>()
      for (const session of this.scope.sessions) {
        for (const client of session.clients ?? []) {
          const label = agentName(session.agent) + ' / ' + client
          const ids = clients.get(label) ?? new Set<string>()
          ids.add(session.id)
          clients.set(label, ids)
        }
      }
      s.clientCounts = Object.fromEntries([...clients].map(([name, ids]) => [name, ids.size]))
      Object.assign(s, {
        synced,
        warning,
        error: '',
        sources: data.sources,
        delta: old === null ? null : summarize(this.scope.daily).tokens - old,
      })
      this.check()
    } catch (e) {
      s.error =
        e instanceof SourceError ||
        (e instanceof Error && e.message.startsWith('Invalid pricing.json'))
          ? e.message
          : 'Refresh failed. Check local storage and source permissions.'
    } finally {
      if (s.busy || s.error) {
        s.progress = undefined
        s.busy = false
        this.emitUpdate()
      }
    }
  }
  start() {
    if (this.status.demo) {
      void this.refresh()
      return
    }
    const roots = sources().map((s) => s.dir)
    this.watcher = chokidar.watch(roots, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (p, stats) =>
        !!stats?.isFile() && !/(?:\.jsonl(?:\.zst)?|\.json|\.db(?:-wal)?)$/.test(p),
      awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
    })
    this.watcher
      .on('all', () => {
        if (!this.store.prefs.watch) return
        clearTimeout(this.pending)
        this.pending = setTimeout(
          () => {
            if (this.store.prefs.watch) void this.refresh(false)
          },
          Math.max(800, this.lastRun + 8000 - Date.now()),
        )
      })
      .on('error', () => {
        this.status.error = 'Watcher unavailable. Periodic reconciliation remains enabled.'
        this.emitUpdate()
      })
    this.timer = setInterval(() => {
      if (this.store.prefs.watch) {
        this.watcher?.add(roots)
        void this.refresh(false)
      }
    }, 60000)
    void this.refresh()
  }
  async close() {
    clearTimeout(this.pending)
    clearInterval(this.timer)
    this.signal.abort()
    await this.watcher?.close()
    await this.running
    this.store.close()
  }
}
