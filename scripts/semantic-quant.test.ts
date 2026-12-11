import { describe, expect, test } from 'bun:test'
import { decodeSemanticBin, encodeSemanticBin, type SemanticHeader } from './semantic-bin'
import { assertAssembleGate, assertAssembleModel } from './semantic-build'
import {
  argsortDesc,
  l2NormalizeRows,
  meanTopKOverlap,
  pcaProject,
  quantizeGlobal,
  ranksFromOrder,
} from './semantic-quant'

function mulberry32(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('int8 rank (#415)', () => {
  test('top-10 overlap with the float ranking stays at or above 80%', () => {
    const rand = mulberry32(415)
    const n = 48
    const d = 32
    const rows = new Float64Array(n * d)
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < d; c++) rows[r * d + c] = rand() * 2 - 1
      rows[r * d + (r % d)] = (rows[r * d + (r % d)] ?? 0) + 3
    }
    l2NormalizeRows(rows, n, d)
    const quant = quantizeGlobal(rows, n, d)
    const queries = Array.from({ length: n }, (_, i) => i)
    const overlap = meanTopKOverlap(rows, quant, queries, 10)
    expect(overlap).toBeGreaterThanOrEqual(0.8)
  })

  test('rank order is deterministic and ties break toward the lower index', () => {
    const scores = [0.2, 0.5, 0.5, 0.1]
    expect(argsortDesc(scores)).toEqual([1, 2, 0, 3])
    expect(argsortDesc(scores)).toEqual(argsortDesc(scores))
    const ranks = ranksFromOrder(argsortDesc(scores))
    expect([...ranks]).toEqual([3, 1, 2, 4])
  })
})

describe('pca and assemble gate (#415)', () => {
  test('pcaProject is deterministic and keeps variance', () => {
    const n = 8
    const d = 4
    const k = 2
    const rows = new Float64Array(n * d)
    for (let i = 0; i < rows.length; i++) rows[i] = ((i * 17) % 11) - 5
    const a = pcaProject(rows, n, d, k)
    const b = pcaProject(rows, n, d, k)
    expect(a.length).toBe(n * k)
    expect([...a]).toEqual([...b])
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += a[i]! * a[i]!
    expect(sum).toBeGreaterThan(0)
  })

  test('assemble refuses a low overlap, a zero scale, and a model mismatch', () => {
    expect(() => assertAssembleGate('en', 0.79, 0.01)).toThrow(/assemble gate/)
    expect(() => assertAssembleGate('en', 0.9, 0)).toThrow(/assemble gate/)
    expect(() => assertAssembleGate('en', 0.8, 0.01)).not.toThrow()
    expect(() => assertAssembleModel('en', 'other', 'intfloat/multilingual-e5-small')).toThrow(/--model/)
    expect(() => assertAssembleModel('en', 'intfloat/multilingual-e5-small', 'intfloat/multilingual-e5-small')).not.toThrow()
  })
})

describe('semantic bin (#415)', () => {
  test('round-trips the header and the int8 matrix', () => {
    const header: SemanticHeader = {
      version: 1,
      lang: 'en',
      dims: 4,
      scale: 0.01,
      model: 'intfloat/multilingual-e5-small',
      licence: 'MIT',
      note: 'computed at build time',
      pin: 'a'.repeat(64),
      words: ['OVEN', 'KITCHEN'],
    }
    const data = Int8Array.of(1, 2, 3, 4, -1, -2, -3, 127)
    const back = decodeSemanticBin(encodeSemanticBin(header, data))
    expect(back.header.words).toEqual(header.words)
    expect(back.header.lang).toBe('en')
    expect(back.header.dims).toBe(4)
    expect(back.header.model).toBe(header.model)
    expect(back.header.licence).toBe('MIT')
    expect(back.header.note).toBe(header.note)
    expect(back.header.pin).toBe(header.pin)
    expect(back.header.scale).toBeCloseTo(0.01)
    expect([...back.data]).toEqual([...data])
  })
})
