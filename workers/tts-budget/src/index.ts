import { DurableObject } from 'cloudflare:workers'

export type TtsBudgetPair = {
  ipKey: string
  ipLimit: number
  globalKey: string
  globalLimit: number
  windowSeconds: number
}

type CounterRequest = {
  key: string
  limit: number
}

type LegacyCounterRow = {
  key: string
  count: number
  reset_at: number
}

type CounterState = {
  count: number
  needsSweep: boolean
}

export class TtsBudget extends DurableObject {
  private tableReady = false
  private lastSweepAt = Number.NEGATIVE_INFINITY

  private prepare(windowMs: number) {
    if (this.tableReady) return
    const sql = this.ctx.storage.sql
    sql.exec(`
      CREATE TABLE IF NOT EXISTS counters (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL,
        migrated_at INTEGER
      )
    `)
    try {
      sql.exec('SELECT migrated_at FROM counters LIMIT 0').toArray()
    } catch {
      sql.exec('ALTER TABLE counters ADD COLUMN migrated_at INTEGER')
    }
    sql.exec(`
      CREATE TABLE IF NOT EXISTS counter_events (
        key TEXT NOT NULL,
        requested_at INTEGER NOT NULL
      )
    `)
    sql.exec(
      'CREATE INDEX IF NOT EXISTS counter_events_key_requested_at ON counter_events (key, requested_at)',
    )
    sql.exec(
      'CREATE INDEX IF NOT EXISTS counter_events_requested_at ON counter_events (requested_at)',
    )
    const now = Date.now()
    sql.exec('BEGIN IMMEDIATE')
    try {
      const legacyRows = sql.exec(
        'SELECT key, count, reset_at FROM counters WHERE migrated_at IS NULL',
      ).toArray() as LegacyCounterRow[]
      for (const row of legacyRows) {
        const count = Number.isFinite(row.count) ? Math.max(0, Math.floor(row.count)) : 0
        if (now < row.reset_at) {
          for (let index = 0; index < count; index += 1) {
            sql.exec('INSERT INTO counter_events (key, requested_at) VALUES (?, ?)', row.key, now)
          }
        }
        sql.exec(
          'UPDATE counters SET count = 0, reset_at = ?, migrated_at = ? WHERE key = ?',
          now + windowMs,
          now,
          row.key,
        )
      }
      sql.exec('COMMIT')
      this.tableReady = true
    } catch (error) {
      try {
        sql.exec('ROLLBACK')
      } catch {}
      throw error
    }
  }

  private readCounter(key: string, now: number, windowMs: number): CounterState {
    const sql = this.ctx.storage.sql
    const row = sql.exec('SELECT reset_at FROM counters WHERE key = ?', key).toArray()[0] as
      | { reset_at: number }
      | undefined
    const result = sql.exec(
      'SELECT COUNT(*) AS count FROM counter_events WHERE key = ? AND requested_at > ?',
      key,
      now - windowMs,
    ).toArray()[0] as { count: number } | undefined
    return {
      count: Number(result?.count ?? 0),
      needsSweep: !row || now >= row.reset_at,
    }
  }

  private writeCounter(key: string, count: number, now: number, windowMs: number) {
    this.ctx.storage.sql.exec(
      `INSERT INTO counters (key, count, reset_at, migrated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = excluded.count,
         reset_at = excluded.reset_at,
         migrated_at = excluded.migrated_at`,
      key,
      count,
      now + windowMs,
      now,
    )
  }

  private async checkAndIncrementMany(
    counters: CounterRequest[],
    windowSeconds: number,
  ): Promise<boolean> {
    const windowMs = windowSeconds * 1000
    if (
      counters.length === 0 ||
      !Number.isFinite(windowMs) ||
      windowMs <= 0 ||
      counters.some(
        (counter) =>
          !counter.key || !Number.isSafeInteger(counter.limit) || counter.limit < 1,
      ) ||
      new Set(counters.map((counter) => counter.key)).size !== counters.length
    ) {
      return false
    }
    this.prepare(windowMs)
    const sql = this.ctx.storage.sql
    const now = Date.now()
    sql.exec('BEGIN IMMEDIATE')
    try {
      const states = counters.map((counter) => this.readCounter(counter.key, now, windowMs))
      if (states.some((state, index) => state.count >= counters[index]!.limit)) {
        sql.exec('ROLLBACK')
        return false
      }
      const periodicSweep = now - this.lastSweepAt >= windowMs
      if (periodicSweep || states.some((state) => state.needsSweep)) {
        sql.exec('DELETE FROM counter_events WHERE requested_at <= ?', now - windowMs)
        sql.exec('DELETE FROM counters WHERE reset_at < ?', now - windowMs)
        if (periodicSweep) this.lastSweepAt = now
      }
      for (const [index, counter] of counters.entries()) {
        const state = states[index]!
        sql.exec(
          'INSERT INTO counter_events (key, requested_at) VALUES (?, ?)',
          counter.key,
          now,
        )
        this.writeCounter(counter.key, state.count + 1, now, windowMs)
      }
      sql.exec('COMMIT')
      return true
    } catch (error) {
      try {
        sql.exec('ROLLBACK')
      } catch {}
      throw error
    }
  }

  async checkAndIncrement(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    return this.checkAndIncrementMany([{ key, limit }], windowSeconds)
  }

  async checkAndIncrementPair(request: TtsBudgetPair): Promise<boolean> {
    return this.checkAndIncrementMany(
      [
        { key: request.ipKey, limit: request.ipLimit },
        { key: request.globalKey, limit: request.globalLimit },
      ],
      request.windowSeconds,
    )
  }
}
