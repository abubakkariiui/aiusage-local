import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Snapshot, Limits, Preferences } from './shared.js'
export const empty = (): Snapshot => ({ daily: [], sessions: [], sources: [] })
export class Store {
  readonly db: DatabaseSync
  constructor(demo = false, dir = process.env.AIUSAGE_HOME || path.join(homedir(), '.aiusage')) {
    if (!demo) mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(demo ? ':memory:' : path.join(dir, 'usage.db'))
    try {
      this.db.exec(
        'PRAGMA locking_mode=EXCLUSIVE; PRAGMA secure_delete=ON; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY,value TEXT NOT NULL); PRAGMA user_version=1; COMMIT;',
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
  save(values: Record<string, unknown>) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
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
