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

function checkCounter(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  return budget.checkAndIncrementPair({
    ipKey: key,
    ipLimit: limit,
    globalKey: 'global',
    globalLimit: 1000,
    windowSeconds,
  })
}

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
    expect(await checkCounter('ip:one', 3, 60)).toBe(true)
    expect(await checkCounter('ip:one', 3, 60)).toBe(true)
    expect(await checkCounter('ip:one', 3, 60)).toBe(true)
  })

  test('resets a counter at the window boundary', async () => {
    expect(await checkCounter('ip:one', 1, 60)).toBe(true)
    now += 1
    expect(await checkCounter('ip:one', 1, 60)).toBe(false)
    now = 1_060_000
    expect(await checkCounter('ip:one', 1, 60)).toBe(true)
    expect(await checkCounter('ip:one', 1, 60)).toBe(false)
  })

  test('enforces the limit without incrementing past it', async () => {
    expect(await checkCounter('ip:one', 2, 60)).toBe(true)
    expect(await checkCounter('ip:one', 2, 60)).toBe(true)
    expect(await checkCounter('ip:one', 2, 60)).toBe(false)
    expect(await checkCounter('ip:one', 2, 60)).toBe(false)
    now = 1_060_000
    expect(await checkCounter('ip:one', 2, 60)).toBe(true)
  })

  test('keeps keys independent', async () => {
    expect(await checkCounter('ip:one', 1, 60)).toBe(true)
    expect(await checkCounter('ip:one', 1, 60)).toBe(false)
    expect(await checkCounter('ip:two', 1, 60)).toBe(true)
    expect(await checkCounter('ip:two', 1, 60)).toBe(false)
  })

  test('sweeps rows expired more than one window ago on the insert path', async () => {
    // now = 1_000_000. Create a row that will become stale.
    expect(await checkCounter('ip:old', 100, 60)).toBe(true)
    // Row: reset_at = 1_060_000

    // Advance 180s — the old row expired 120s ago (more than one 60s window).
    now = 1_180_000

    // Insert a new key — triggers the sweep on the insert path.
    // Sweep threshold: now - 60_000 = 1_120_000. Old row reset_at 1_060_000 < 1_120_000 → deleted.
    expect(await checkCounter('ip:new', 100, 60)).toBe(true)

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
    expect(await checkCounter('ip:one', 0, 60)).toBe(false)
    expect(await checkCounter('ip:one', -1, 60)).toBe(false)
    expect(await checkCounter('ip:one', 1, 0)).toBe(false)
    expect(await checkCounter('ip:one', 1, -1)).toBe(false)
  })

  test('does not sweep rows still within their grace window', async () => {
    // now = 1_000_000. Create a row.
    expect(await checkCounter('ip:recent', 100, 60)).toBe(true)
    // Row: reset_at = 1_060_000

    // Advance 90s — the row expired 30s ago (less than one 60s window grace).
    now = 1_090_000

    // Insert a new key — triggers the sweep.
    // Sweep threshold: now - 60_000 = 1_030_000. Row reset_at 1_060_000 > 1_030_000 → kept.
    expect(await checkCounter('ip:other', 100, 60)).toBe(true)

    // The recent row should still exist (within grace window).
    const rows = database
      .query('SELECT key FROM counters WHERE key = ?')
      .all('ip:recent') as SqlRow[]
    expect(rows).toHaveLength(1)
  })
})

describe('TtsBudget atomic rolling caps', () => {
  type PairRequest = {
    ipKey: string
    ipLimit: number
    globalKey: string
    globalLimit: number
    windowSeconds: number
  }

  function check(request: PairRequest): Promise<boolean> {
    return (
      budget as unknown as {
        checkAndIncrementPair: (input: PairRequest) => Promise<boolean>
      }
    ).checkAndIncrementPair(request)
  }

  test('global rejection does not insert or increment the per-IP counter', async () => {
    database
      .query(
        'CREATE TABLE counters (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)',
      )
      .run()
    database
      .query('INSERT INTO counters (key, count, reset_at) VALUES (?, ?, ?)')
      .run('global', 2, now + 60_000)

    expect(
      await check({
        ipKey: 'ip:new',
        ipLimit: 3,
        globalKey: 'global',
        globalLimit: 2,
        windowSeconds: 60,
      }),
    ).toBe(false)
    expect(database.query('SELECT key FROM counters WHERE key = ?').all('ip:new')).toHaveLength(0)
  })

  test('rolling window rejects a burst across the old fixed-window boundary', async () => {
    const request = {
      ipKey: 'ip:rolling',
      ipLimit: 3,
      globalKey: 'global',
      globalLimit: 100,
      windowSeconds: 60,
    }
    expect(await check(request)).toBe(true)
    now += 59_000
    expect(await check(request)).toBe(true)
    expect(await check(request)).toBe(true)
    now += 1_000
    expect(await check(request)).toBe(true)
    expect(await check(request)).toBe(false)
  })

  test('single-counter RPC remains compatible during a Worker-first deploy', async () => {
    const legacy = (key: string, limit: number, windowSeconds: number) =>
      (
        budget as unknown as {
          checkAndIncrement: (key: string, limit: number, windowSeconds: number) => Promise<boolean>
        }
      ).checkAndIncrement(key, limit, windowSeconds)
    expect(await legacy('ip:legacy', 1, 60)).toBe(true)
    expect(await legacy('ip:legacy', 1, 60)).toBe(false)
    now += 60_000
    expect(await legacy('ip:legacy', 1, 60)).toBe(true)
  })

  test('continuous traffic still sweeps another key’s expired events', async () => {
    expect(await checkCounter('ip:old', 100, 60)).toBe(true)
    now += 30_000
    expect(await checkCounter('ip:active', 100, 60)).toBe(true)
    now += 30_000
    expect(await checkCounter('ip:active', 100, 60)).toBe(true)
    const rows = database
      .query('SELECT requested_at FROM counter_events WHERE key = ?')
      .all('ip:old') as SqlRow[]
    expect(rows).toHaveLength(0)
  })
})
