import type { Indexed } from './adapter.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Snapshot, Limits, Preferences } from './shared.js'
export const empty = (): Snapshot => ({ daily: [], sessions: [], sources: [] })
export class Store {
  readonly pricingFile: string
  readonly db: DatabaseSync
  constructor(demo = false, dir = process.env.AIUSAGE_HOME || path.join(homedir(), '.aiusage')) {
    this.pricingFile = path.join(dir, 'pricing.json')
    if (!demo) mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(demo ? ':memory:' : path.join(dir, 'usage.db'))
    try {
      this.db.exec(
        'PRAGMA locking_mode=EXCLUSIVE; PRAGMA secure_delete=ON; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS file_index (key TEXT PRIMARY KEY, stamp TEXT NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, day TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS by_day ON events(day); PRAGMA user_version=2; COMMIT;',
      )
    } catch {
      this.db.close()
      throw new Error(
        'Analytics database busy or inaccessible. Close other AIUsage processes and check permissions.',
      )
    }
  }
  get<T>(key: string, initial: T): T {
    const row = this.db.prepare('SELECT value FROM state WHERE key=?').get(key)
    return row ? JSON.parse(String(row.value)) : initial
  }
  cached<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM file_index WHERE key=?').get(key)
    if (row) return JSON.parse(String(row.data))
  }
  hasEvents() {
    return !!this.db.prepare('SELECT 1 FROM events LIMIT 1').get()
  }
  *range(from: string, to: string): Generator<Indexed> {
    for (const row of this.db
      .prepare('SELECT data FROM events WHERE day BETWEEN ? AND ? ORDER BY id')
      .iterate(from, to))
      yield JSON.parse(String(row.data))
  }
  save(
    values: Record<string, unknown>,
    events?: Indexed[],
    files?: Map<string, { stamp: string }>,
  ) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (files) {
        const old = new Map(
          this.db
            .prepare('SELECT key, stamp FROM file_index')
            .all()
            .map((r) => [String(r.key), r.stamp]),
        )
        const put = this.db.prepare('INSERT OR REPLACE INTO file_index VALUES (?,?,?)')
        for (const [key, file] of files) {
          if (old.get(key) !== file.stamp) put.run(key, file.stamp, JSON.stringify(file))
          old.delete(key)
        }
        const del = this.db.prepare('DELETE FROM file_index WHERE key=?')
        for (const key of old.keys()) del.run(key)
      }
      if (events) {
        const put = this.db.prepare('INSERT OR REPLACE INTO events(id,day,data) VALUES (?,?,?)')
        const prior = this.db.prepare('SELECT data FROM events WHERE id=?')
        for (const [i, event] of events.entries()) {
          const text = JSON.stringify(event)
          if (prior.get(i)?.data !== text) put.run(i, event.day, text)
        }
        this.db.prepare('DELETE FROM events WHERE id>=?').run(events.length)
      }
      const stmt = this.db.prepare('INSERT OR REPLACE INTO state VALUES (?,?)')
      for (const [key, v] of Object.entries(values)) stmt.run(key, JSON.stringify(v))
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  get prefs() {
    return this.get<Preferences>('prefs', {
      theme: 'dark',
      watch: true,
      notifications: false,
      aliases: {},
    })
  }
  get limits() {
    return this.get<Limits>('limits', { daily: 0, weekly: 0, monthly: 0, subscription: 0 })
  }
  close() {
    this.db.close()
  }
}
