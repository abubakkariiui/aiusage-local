import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import chokidar, { type FSWatcher } from 'chokidar'
import { Store, empty } from './database.js'
import { Scanner, sources } from './sources.js'
import { report, SourceError } from './adapter.js'
import { demo } from './demo.js'
import {
  agentName,
  dayKey,
  periodStarts,
  type Snapshot,
  type Status,
  type Limits,
  type Preferences,
} from './shared.js'
import { summarize } from './analytics.js'
export class Engine extends EventEmitter {
  scanner = new Scanner()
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
  constructor(isDemo: boolean, provider = '', store = new Store(isDemo)) {
    super()
    this.store = store
    this.data = store.get('snapshot', empty())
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
    const agent = this.status.provider
    return !agent
      ? this.data
      : {
          ...this.data,
          daily: this.data.daily.filter((r) => r.agent === agent),
          sessions: this.data.sessions.filter((r) => r.agent === agent),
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
    this.scanner = new Scanner()
    this.store.save({
      snapshot: empty(),
      warning: '',
      synced: '',
      sent: {},
      prefs: { ...this.store.prefs, aliases: {} },
    })
    this.data = empty()
    Object.assign(this.status, {
      logFiles: undefined,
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
      const scan = s.demo ? undefined : await this.scanner.scan(signal)
      s.logFiles = scan?.logFiles
      const full = force || Date.now() - this.lastFull >= 15 * 60 * 1000 || !!s.error
      if (!full && scan && scan.signature === this.scanner.signature) return
      if (!s.busy) {
        s.busy = true
        this.emitUpdate()
      }
      this.lastRun = Date.now()
      // A suffix snapshot is safe only when it contains every changed session in full.
      let since = full ? undefined : scan?.since
      if (since) {
        const boundary = since
        if (
          this.data.daily.some((r) => !['claude', 'codex'].includes(r.agent)) ||
          this.data.sessions.some(
            (r) => !r.dates.length || (r.dates[0] < boundary && r.dates.at(-1)! >= boundary),
          )
        )
          since = undefined
      }
      let data = scan ? await report(signal, scan.meta, scan.env, since) : demo()
      if (since && scan) {
        const boundary = since
        if (
          data.sessions.some((r) => !r.dates.length || r.dates[0] < boundary) ||
          data.daily.some((r) => !['claude', 'codex'].includes(r.agent))
        ) {
          data = await report(signal, scan.meta, scan.env)
        } else {
          data.daily = [...this.data.daily.filter((r) => r.day < boundary), ...data.daily]
          data.sessions = [...this.data.sessions.filter((r) => r.dates[0] < boundary), ...data.sessions]
          data.sources = [...new Set(data.daily.map((r) => agentName(r.agent)))]
        }
      } else this.lastFull = Date.now()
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
      const old = s.synced ? summarize(this.scope.daily).tokens : null
      this.store.save({ snapshot: data, synced, warning })
      this.data = data
      if (scan) this.scanner.commit(scan.signature)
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
        e instanceof SourceError
          ? e.message
          : 'Refresh failed. Check local storage and source permissions.'
    } finally {
      if (s.busy || s.error) {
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
        !!stats?.isFile() && !/(?:\.jsonl(?:\.zst)?|[\\/]ui_messages\.json)$/.test(p),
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
