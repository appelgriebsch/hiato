/**
 * Int8 cosine ranking for the Semantic spike (#415).
 * Vectors are L2-normalised, then quantised with one shared scale.
 * Rank ties break toward the lower index so the order is deterministic.
 */

export type QuantizedMatrix = {
  data: Int8Array
  rows: number
  cols: number
  /** int8 ≈ round(float / scale), clipped to [-127, 127]. */
  scale: number
}

export function l2NormalizeRows(rows: Float64Array, n: number, d: number): void {
  for (let r = 0; r < n; r++) {
    let sum = 0
    const off = r * d
    for (let c = 0; c < d; c++) {
      const v = rows[off + c]!
      sum += v * v
    }
    const inv = sum > 0 ? 1 / Math.sqrt(sum) : 0
    for (let c = 0; c < d; c++) rows[off + c] = rows[off + c]! * inv
  }
}

export function quantizeGlobal(rows: Float64Array, n: number, d: number): QuantizedMatrix {
  let max = 0
  for (let i = 0; i < n * d; i++) {
    const a = Math.abs(rows[i]!)
    if (a > max) max = a
  }
  const scale = max === 0 ? 1 : max / 127
  const data = new Int8Array(n * d)
  for (let i = 0; i < n * d; i++) {
    const q = Math.round(rows[i]! / scale)
    data[i] = q > 127 ? 127 : q < -127 ? -127 : q
  }
  return { data, rows: n, cols: d, scale }
}

export function int8Dot(data: Int8Array, cols: number, i: number, j: number): number {
  let dot = 0
  const a = i * cols
  const b = j * cols
  for (let c = 0; c < cols; c++) dot += data[a + c]! * data[b + c]!
  return dot
}

/** Descending score, then ascending index. */
export function argsortDesc(scores: ArrayLike<number>): number[] {
  const idx = Array.from({ length: scores.length }, (_, i) => i)
  idx.sort((a, b) => scores[b]! - scores[a]! || a - b)
  return idx
}

/** 1-based ranks. Rank 1 is the highest score. */
export function ranksFromOrder(order: readonly number[]): Int32Array {
  const ranks = new Int32Array(order.length)
  for (let place = 0; place < order.length; place++) ranks[order[place]!] = place + 1
  return ranks
}

export function topKFromOrder(order: readonly number[], k: number): number[] {
  const n = Math.min(k, order.length)
  return order.slice(0, n)
}

/** |intersection| / k. Both lists are length k. */
export function topKOverlap(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0) return 1
  const set = new Set(a)
  let hit = 0
  for (const x of b) if (set.has(x)) hit++
  return hit / a.length
}

export function floatDot(rows: Float64Array, cols: number, i: number, j: number): number {
  let dot = 0
  const a = i * cols
  const b = j * cols
  for (let c = 0; c < cols; c++) dot += rows[a + c]! * rows[b + c]!
  return dot
}

/**
 * Mean top-k overlap between float dots and int8 dots.
 * `queries` indexes the rows used as the answer vector.
 */
export function meanTopKOverlap(
  rows: Float64Array,
  quant: QuantizedMatrix,
  queries: readonly number[],
  k: number,
): number {
  const n = quant.rows
  const d = quant.cols
  let sum = 0
  const floatScores = new Float64Array(n)
  const intScores = new Float64Array(n)
  for (const q of queries) {
    for (let i = 0; i < n; i++) {
      floatScores[i] = floatDot(rows, d, q, i)
      intScores[i] = int8Dot(quant.data, d, q, i)
    }
    const a = topKFromOrder(argsortDesc(floatScores), k)
    const b = topKFromOrder(argsortDesc(intScores), k)
    sum += topKOverlap(a, b)
  }
  return queries.length === 0 ? 1 : sum / queries.length
}

/**
 * Project centred rows onto the top `k` principal axes (column-major eigenvectors).
 * Returns a new n×k matrix. The basis is deterministic for a given input.
 */
export function pcaProject(rows: Float64Array, n: number, d: number, k: number): Float64Array {
  const dims = Math.min(k, d, n)
  const mean = new Float64Array(d)
  for (let r = 0; r < n; r++) {
    const off = r * d
    for (let c = 0; c < d; c++) mean[c] = mean[c]! + rows[off + c]!
  }
  for (let c = 0; c < d; c++) mean[c] = mean[c]! / n

  const cov = new Float64Array(d * d)
  for (let r = 0; r < n; r++) {
    const off = r * d
    for (let c = 0; c < d; c++) {
      const xc = rows[off + c]! - mean[c]!
      for (let e = c; e < d; e++) cov[c * d + e] = cov[c * d + e]! + xc * (rows[off + e]! - mean[e]!)
    }
  }
  for (let c = 0; c < d; c++) {
    for (let e = c; e < d; e++) {
      const v = cov[c * d + e]! / n
      cov[c * d + e] = v
      cov[e * d + c] = v
    }
  }

  const basis = topEigenvectors(cov, d, dims)
  const out = new Float64Array(n * dims)
  for (let r = 0; r < n; r++) {
    const off = r * d
    for (let comp = 0; comp < dims; comp++) {
      let y = 0
      const b = comp * d
      for (let c = 0; c < d; c++) y += (rows[off + c]! - mean[c]!) * basis[b + c]!
      out[r * dims + comp] = y
    }
  }
  return out
}

function topEigenvectors(cov: Float64Array, d: number, k: number): Float64Array {
  const basis = new Float64Array(k * d)
  const work = new Float64Array(d)
  for (let comp = 0; comp < k; comp++) {
    for (let i = 0; i < d; i++) work[i] = Math.sin(i + 1 + comp * 0.17)
    for (let iter = 0; iter < 40; iter++) {
      const next = new Float64Array(d)
      for (let r = 0; r < d; r++) {
        let y = 0
        const row = r * d
        for (let c = 0; c < d; c++) y += cov[row + c]! * work[c]!
        next[r] = y
      }
      for (let p = 0; p < comp; p++) {
        const u = p * d
        let dot = 0
        for (let i = 0; i < d; i++) dot += next[i]! * basis[u + i]!
        for (let i = 0; i < d; i++) next[i] = next[i]! - dot * basis[u + i]!
      }
      let norm = 0
      for (let i = 0; i < d; i++) norm += next[i]! * next[i]!
      norm = norm > 0 ? 1 / Math.sqrt(norm) : 0
      for (let i = 0; i < d; i++) work[i] = next[i]! * norm
    }
    basis.set(work, comp * d)
  }
  return basis
}
