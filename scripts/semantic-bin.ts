/**
 * `public/semantic/<lang>.bin` (#415).
 * Little-endian header, then Pack-order words, then row-major int8 vectors.
 * The forms file is separate so CC-BY-SA surfaces stay out of this MIT blob.
 */
import { createHash } from 'node:crypto'
import { PACK_CEFR_LEVELS, type PackLang } from '../src/packs/schema'
import type { PackPinFile } from './pack-pin'

export const SEMANTIC_MAGIC = 'HIATOSEM'
export const SEMANTIC_VERSION = 1
export const SEMANTIC_NOTE = 'computed at build time'

export type SemanticHeader = {
  version: number
  lang: string
  dims: number
  scale: number
  model: string
  licence: string
  note: string
  /** Ties the file to `scripts/data/pack-pin.json` and the lemma list. */
  pin: string
  words: string[]
}

export type FormsFile = {
  v: 1
  lang: string
  pin: string
  lemmas: number
  licence: string
  attribution: string
  fc: string
}

const FORMS_LICENCE = 'CC-BY-SA-4.0'
const FORMS_ATTRIBUTION =
  'Wiktextract forms (kaikki.org, CC BY-SA 4.0). Front-coded at build time. Computed at build time.'

export function formsFile(lang: string, pin: string, lemmas: number, fc: string): FormsFile {
  return { v: 1, lang, pin, lemmas, licence: FORMS_LICENCE, attribution: FORMS_ATTRIBUTION, fc }
}

/** SHA-256 over each band's pin version, lemma-order hash and body hash. */
export function semanticPin(pin: PackPinFile, lang: PackLang): string {
  const lines = PACK_CEFR_LEVELS.map((cefr) => {
    const entry = pin[`${lang}/${cefr}.json`]
    if (!entry) throw new Error(`missing pack pin ${lang}/${cefr}.json`)
    return `${cefr}:${entry.version}:${entry.order}:${entry.body}`
  })
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

function encodeUtf8(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

function pushU8(parts: Uint8Array[], n: number): void {
  parts.push(Uint8Array.of(n & 0xff))
}

function pushU16(parts: Uint8Array[], n: number): void {
  const b = new Uint8Array(2)
  new DataView(b.buffer).setUint16(0, n, true)
  parts.push(b)
}

function pushU32(parts: Uint8Array[], n: number): void {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  parts.push(b)
}

function pushF32(parts: Uint8Array[], n: number): void {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setFloat32(0, n, true)
  parts.push(b)
}

function pushStr8(parts: Uint8Array[], s: string): void {
  const bytes = encodeUtf8(s)
  if (bytes.length > 255) throw new Error(`string longer than 255 bytes: ${s.slice(0, 24)}`)
  pushU8(parts, bytes.length)
  parts.push(bytes)
}

function pushStr16(parts: Uint8Array[], s: string): void {
  const bytes = encodeUtf8(s)
  if (bytes.length > 65535) throw new Error('string longer than 65535 bytes')
  pushU16(parts, bytes.length)
  parts.push(bytes)
}

export function encodeSemanticBin(header: SemanticHeader, data: Int8Array): Uint8Array {
  if (header.version !== SEMANTIC_VERSION) throw new Error(`unsupported version ${header.version}`)
  if (data.length !== header.words.length * header.dims) {
    throw new Error(`matrix length ${data.length} != ${header.words.length} * ${header.dims}`)
  }
  const parts: Uint8Array[] = [encodeUtf8(SEMANTIC_MAGIC)]
  pushU8(parts, header.version)
  pushStr8(parts, header.lang)
  pushU16(parts, header.dims)
  pushU32(parts, header.words.length)
  pushF32(parts, header.scale)
  pushStr16(parts, header.model)
  pushStr16(parts, header.licence)
  pushStr16(parts, header.note)
  pushStr8(parts, header.pin)
  if (header.pin.length !== 64) throw new Error('pin must be a sha256 hex string')
  for (const word of header.words) pushStr8(parts, word)
  parts.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  const len = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(len)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

class Reader {
  private buf: Uint8Array
  private view: DataView
  private o = 0
  constructor(buf: Uint8Array) {
    this.buf = buf
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  u8(): number {
    const n = this.buf[this.o]
    if (n === undefined) throw new Error('semantic bin: truncated')
    this.o += 1
    return n
  }
  u16(): number {
    const n = this.view.getUint16(this.o, true)
    this.o += 2
    return n
  }
  u32(): number {
    const n = this.view.getUint32(this.o, true)
    this.o += 4
    return n
  }
  f32(): number {
    const n = this.view.getFloat32(this.o, true)
    this.o += 4
    return n
  }
  str8(): string {
    const n = this.u8()
    return this.str(n)
  }
  str16(): string {
    const n = this.u16()
    return this.str(n)
  }
  private str(n: number): string {
    const slice = this.buf.subarray(this.o, this.o + n)
    if (slice.length !== n) throw new Error('semantic bin: truncated string')
    this.o += n
    return new TextDecoder().decode(slice)
  }
  rest(n: number): Int8Array {
    if (this.o + n > this.buf.length) throw new Error('semantic bin: truncated matrix')
    const out = new Int8Array(this.buf.buffer, this.buf.byteOffset + this.o, n)
    this.o += n
    return out
  }
}

export function decodeSemanticBin(buf: Uint8Array): { header: SemanticHeader; data: Int8Array } {
  const r = new Reader(buf)
  const magic = new TextDecoder().decode(buf.subarray(0, SEMANTIC_MAGIC.length))
  if (magic !== SEMANTIC_MAGIC) throw new Error(`semantic bin: bad magic ${magic}`)
  r.u8()
  r.u8()
  r.u8()
  r.u8()
  r.u8()
  r.u8()
  r.u8()
  r.u8()
  const version = r.u8()
  const lang = r.str8()
  const dims = r.u16()
  const count = r.u32()
  const scale = r.f32()
  const model = r.str16()
  const licence = r.str16()
  const note = r.str16()
  const pin = r.str8()
  const words: string[] = []
  for (let i = 0; i < count; i++) words.push(r.str8())
  const data = r.rest(count * dims)
  return { header: { version, lang, dims, scale, model, licence, note, pin, words }, data }
}
