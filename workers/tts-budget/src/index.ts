import { DurableObject } from 'cloudflare:workers'

type CounterRow = {
  count: number
  reset_at: number
}

export class TtsBudget extends DurableObject {
  private tableReady = false

  async checkAndIncrement(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    if (limit < 1 || windowSeconds < 1) return false
    const sql = this.ctx.storage.sql
    if (!this.tableReady) {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS counters (
          key TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          reset_at INTEGER NOT NULL
        )
      `)
      this.tableReady = true
    }
    const now = Date.now()
    const row = sql.exec(
      'SELECT count, reset_at FROM counters WHERE key = ?',
      key,
    ).toArray()[0] as CounterRow | undefined

    if (row && now < row.reset_at) {
      if (row.count >= limit) return false
      sql.exec('UPDATE counters SET count = count + 1 WHERE key = ?', key)
      return true
    }

    // Sweep rows expired more than one full window ago so one-time visitor
    // IPs do not accumulate indefinitely. Runs only on the insert path
    // (new key or window reset), not on every increment.
    sql.exec('DELETE FROM counters WHERE reset_at < ?', now - windowSeconds * 1000)
    sql.exec(
      `INSERT INTO counters (key, count, reset_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = excluded.count,
         reset_at = excluded.reset_at`,
      key,
      now + windowSeconds * 1000,
    )
    return true
  }
}
