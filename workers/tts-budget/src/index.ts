import { DurableObject } from 'cloudflare:workers'

export type TtsBudgetPair = {
  ipKey: string
  ipLimit: number
  globalKey: string
  globalLimit: number
  windowSeconds: number
}

type CounterRow = {
  count: number
  reset_at: number
  timestamps: string | null
}

type CounterState = {
  timestamps: number[]
  needsSweep: boolean
}

export class TtsBudget extends DurableObject {
  private tableReady = false

  private prepare() {
    const sql = this.ctx.storage.sql
    if (this.tableReady) return
    sql.exec(`
      CREATE TABLE IF NOT EXISTS counters (
        key TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL,
        timestamps TEXT
      )
    `)
    try {
      sql.exec('SELECT timestamps FROM counters LIMIT 0').toArray()
    } catch {
      sql.exec('ALTER TABLE counters ADD COLUMN timestamps TEXT')
    }
    this.tableReady = true
  }

  private readCounter(key: string, now: number, windowMs: number, limit: number): CounterState {
    const row = this.ctx.storage.sql.exec(
      'SELECT count, reset_at, timestamps FROM counters WHERE key = ?',
      key,
    ).toArray()[0] as CounterRow | undefined
    if (!row || now >= row.reset_at) return { timestamps: [], needsSweep: true }
    if (row.timestamps === null) {
      const count = Number.isFinite(row.count)
        ? Math.max(0, Math.min(limit, Math.floor(row.count)))
        : limit
      return { timestamps: Array(count).fill(now), needsSweep: false }
    }
    try {
      const parsed: unknown = JSON.parse(row.timestamps)
      if (
        !Array.isArray(parsed) ||
        parsed.some((value) => typeof value !== 'number' || !Number.isFinite(value))
      ) {
        return { timestamps: Array(limit).fill(now), needsSweep: false }
      }
      return {
        timestamps: parsed.filter(
          (value): value is number => value > now - windowMs,
        ),
        needsSweep: false,
      }
    } catch {
      return { timestamps: Array(limit).fill(now), needsSweep: false }
    }
  }

  private writeCounter(key: string, timestamps: number[], now: number, windowMs: number) {
    this.ctx.storage.sql.exec(
      `INSERT INTO counters (key, count, reset_at, timestamps) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = excluded.count,
         reset_at = excluded.reset_at,
         timestamps = excluded.timestamps`,
      key,
      timestamps.length,
      now + windowMs,
      JSON.stringify(timestamps),
    )
  }

  async checkAndIncrementPair(request: TtsBudgetPair): Promise<boolean> {
    if (
      !request.ipKey ||
      !request.globalKey ||
      request.ipKey === request.globalKey ||
      !Number.isSafeInteger(request.ipLimit) ||
      !Number.isSafeInteger(request.globalLimit) ||
      request.ipLimit < 1 ||
      request.globalLimit < 1 ||
      !Number.isFinite(request.windowSeconds) ||
      request.windowSeconds <= 0
    ) {
      return false
    }
    this.prepare()
    const sql = this.ctx.storage.sql
    const now = Date.now()
    const windowMs = request.windowSeconds * 1000
    sql.exec('BEGIN IMMEDIATE')
    try {
      const ip = this.readCounter(request.ipKey, now, windowMs, request.ipLimit)
      const global = this.readCounter(
        request.globalKey,
        now,
        windowMs,
        request.globalLimit,
      )
      if (
        ip.timestamps.length >= request.ipLimit ||
        global.timestamps.length >= request.globalLimit
      ) {
        sql.exec('ROLLBACK')
        return false
      }
      if (ip.needsSweep || global.needsSweep) {
        sql.exec('DELETE FROM counters WHERE reset_at < ?', now - windowMs)
      }
      ip.timestamps.push(now)
      global.timestamps.push(now)
      this.writeCounter(request.ipKey, ip.timestamps, now, windowMs)
      this.writeCounter(request.globalKey, global.timestamps, now, windowMs)
      sql.exec('COMMIT')
      return true
    } catch (error) {
      try {
        sql.exec('ROLLBACK')
      } catch {}
      throw error
    }
  }
}
