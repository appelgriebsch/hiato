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
})
