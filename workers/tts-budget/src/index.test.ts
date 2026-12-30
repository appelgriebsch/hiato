import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Database } from 'bun:sqlite'

type SqlRow = Record<string, unknown>
type SqlCursor = { toArray: () => SqlRow[] }
type TestContext = {
  storage: {
    sql: {
      exec: (query: string, ...params: unknown[]) => SqlCursor
    }
  }
}

class DurableObjectStub {
  ctx: TestContext

  constructor(ctx: TestContext) {
    this.ctx = ctx
  }
}

mock.module('cloudflare:workers', () => ({ DurableObject: DurableObjectStub }))

const { TtsBudget } = await import('./index')
const originalDateNow = Date.now
let database: Database
let budget: InstanceType<typeof TtsBudget>
let now: number

beforeEach(() => {
  now = 1_000_000
  Date.now = () => now
  database = new Database(':memory:')
  const context: TestContext = {
    storage: {
      sql: {
        exec: (query, ...params) => {
          const statement = database.query(query)
          if (/^\s*SELECT\b/i.test(query)) {
            return { toArray: () => statement.all(...params) as SqlRow[] }
          }
          statement.run(...params)
          return { toArray: () => [] }
        },
      },
    },
  }
  budget = new TtsBudget(context as never, {})
})

afterEach(() => {
  database.close()
  Date.now = originalDateNow
})

describe('TtsBudget', () => {
  test('increments a counter when requests are allowed', async () => {
    expect(await budget.checkAndIncrement('ip:one', 3, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 3, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 3, 60)).toBe(true)
  })

  test('resets a counter at the window boundary', async () => {
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(true)
    now += 1
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(false)
    now = 1_060_000
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(false)
  })

  test('enforces the limit without incrementing past it', async () => {
    expect(await budget.checkAndIncrement('ip:one', 2, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 2, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 2, 60)).toBe(false)
    expect(await budget.checkAndIncrement('ip:one', 2, 60)).toBe(false)
    now = 1_060_000
    expect(await budget.checkAndIncrement('ip:one', 2, 60)).toBe(true)
  })

  test('keeps keys independent', async () => {
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:one', 1, 60)).toBe(false)
    expect(await budget.checkAndIncrement('ip:two', 1, 60)).toBe(true)
    expect(await budget.checkAndIncrement('ip:two', 1, 60)).toBe(false)
  })

  test('sweeps rows expired more than one window ago on the insert path', async () => {
    // now = 1_000_000. Create a row that will become stale.
    expect(await budget.checkAndIncrement('ip:old', 100, 60)).toBe(true)
    // Row: reset_at = 1_060_000

    // Advance 180s — the old row expired 120s ago (more than one 60s window).
    now = 1_180_000

    // Insert a new key — triggers the sweep on the insert path.
    // Sweep threshold: now - 60_000 = 1_120_000. Old row reset_at 1_060_000 < 1_120_000 → deleted.
    expect(await budget.checkAndIncrement('ip:new', 100, 60)).toBe(true)

    // Verify the old row was physically removed from the table.
    const rows = database
      .query('SELECT key FROM counters WHERE key = ?')
      .all('ip:old') as SqlRow[]
    expect(rows).toHaveLength(0)

    // Verify the new row exists.
    const newRows = database
      .query('SELECT key FROM counters WHERE key = ?')
      .all('ip:new') as SqlRow[]
    expect(newRows).toHaveLength(1)
  })

  test('rejects non-positive limit or windowSeconds', async () => {
    expect(await budget.checkAndIncrement('ip:one', 0, 60)).toBe(false)
    expect(await budget.checkAndIncrement('ip:one', -1, 60)).toBe(false)
    expect(await budget.checkAndIncrement('ip:one', 1, 0)).toBe(false)
    expect(await budget.checkAndIncrement('ip:one', 1, -1)).toBe(false)
  })

  test('does not sweep rows still within their grace window', async () => {
    // now = 1_000_000. Create a row.
    expect(await budget.checkAndIncrement('ip:recent', 100, 60)).toBe(true)
    // Row: reset_at = 1_060_000

    // Advance 90s — the row expired 30s ago (less than one 60s window grace).
    now = 1_090_000

    // Insert a new key — triggers the sweep.
    // Sweep threshold: now - 60_000 = 1_030_000. Row reset_at 1_060_000 > 1_030_000 → kept.
    expect(await budget.checkAndIncrement('ip:other', 100, 60)).toBe(true)

    // The recent row should still exist (within grace window).
    const rows = database
      .query('SELECT key FROM counters WHERE key = ?')
      .all('ip:recent') as SqlRow[]
    expect(rows).toHaveLength(1)
  })
})
