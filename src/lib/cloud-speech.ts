import type { PackLang } from '@/packs/schema'
import { emitActivity } from '@/lib/speech'

/**
 * Opt-in cloud speech via /api/tts (ADR 0071, #458). Off by default.
 * `hiato.cloud-speech` is { "v": 1, "on": boolean }, same pattern as
 * `hiato.sound` (src/lib/sound.ts). getCloudSpeechOn() reads storage on each
 * call so another tab's write is heard. A failed write keeps this tab's
 * in-memory value. speakLemmaCloud never throws — any failure returns false
 * so the caller falls back to on-device speech silently.
 */

export const CLOUD_SPEECH_STORAGE_KEY = 'hiato.cloud-speech'
export const CLOUD_SPEECH_TIMEOUT_MS = 20_000

let sessionOn = false
let persistFailed = false

function readStored(): boolean {
  try {
    const raw = localStorage.getItem(CLOUD_SPEECH_STORAGE_KEY)
    if (!raw) return false
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return false
    const row = parsed as { v?: unknown; on?: unknown }
    return row.v === 1 && row.on === true
  } catch {
    return false
  }
}

export function getCloudSpeechOn(): boolean {
  return persistFailed ? sessionOn : readStored()
}

export function setCloudSpeechOn(on: boolean): void {
  sessionOn = on
  try {
    localStorage.setItem(CLOUD_SPEECH_STORAGE_KEY, JSON.stringify({ v: 1, on }))
    persistFailed = false
  } catch {
    persistFailed = true
  }
}

/** About switch: re-render when another tab writes `hiato.cloud-speech`. */
export function subscribeCloudSpeechChange(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.key && event.key !== CLOUD_SPEECH_STORAGE_KEY) return
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

/** iOS Ring/Silent mutes ambient audio. A pronunciation tap is playback. */
function setPlaybackAudioSession(): void {
  try {
    const nav = globalThis.navigator as
      | { audioSession?: { type?: string } }
      | null
      | undefined
    const session = nav?.audioSession
    if (!session) return
    session.type = 'playback'
  } catch {
    /* missing or read-only — play() still runs */
  }
}

/**
 * Fetch cloud TTS audio for `lemma` and play it. Returns true when audio
 * started playing, false on any failure (network error, non-OK response,
 * decode error, play rejection, audio error event). Never throws.
 *
 * The activity indicator fires at fetch *start* — cloud TTS has 1–3s
 * time-to-first-audio, and without this the button looks dead mid-fetch.
 *
 * A generation counter guards the activity indicator: only the latest call
 * may emit activity changes. A stale call settling must not clear the
 * indicator while a newer call is still fetching or playing (mirrors the
 * speakGeneration pattern in speech.ts).
 */
let cloudGeneration = 0
let cloudTail: Promise<boolean> = Promise.resolve(false)
let activeKey: string | null = null
let activePromise: Promise<boolean> | null = null

async function performCloudSpeech(
  lemma: string,
  lang: PackLang,
  generation: number,
): Promise<boolean> {
  const emitIfCurrent = (on: boolean) => {
    if (generation === cloudGeneration) emitActivity(on)
  }
  if (generation !== cloudGeneration) return false
  emitIfCurrent(true)
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lemma, lang }),
      signal: AbortSignal.timeout(CLOUD_SPEECH_TIMEOUT_MS),
    })
    if (!res.ok) {
      emitIfCurrent(false)
      return false
    }
    const buf = await res.arrayBuffer()
    const blob = new Blob([buf], { type: 'audio/mpeg' })
    const url = URL.createObjectURL(blob)

    return await new Promise<boolean>((resolve) => {
      const audio = new Audio(url)
      let settled = false
      let watchdog: ReturnType<typeof setTimeout> | undefined
      const settle = (ok: boolean) => {
        if (settled) return
        settled = true
        if (watchdog !== undefined) clearTimeout(watchdog)
        emitIfCurrent(false)
        URL.revokeObjectURL(url)
        resolve(ok)
      }
      audio.onended = () => settle(true)
      audio.onerror = () => settle(false)
      watchdog = setTimeout(() => {
        settle(false)
        try {
          audio.pause()
        } catch {}
      }, CLOUD_SPEECH_TIMEOUT_MS)
      setPlaybackAudioSession()
      try {
        audio.play().catch(() => settle(false))
      } catch {
        settle(false)
      }
    })
  } catch {
    emitIfCurrent(false)
    return false
  }
}

export function speakLemmaCloud(lemma: string, lang: PackLang): Promise<boolean> {
  const key = JSON.stringify([lemma, lang])
  if (activePromise && activeKey === key) return activePromise
  const generation = ++cloudGeneration
  const promise = cloudTail.then(
    () => performCloudSpeech(lemma, lang, generation),
    () => performCloudSpeech(lemma, lang, generation),
  )
  cloudTail = promise
  activeKey = key
  activePromise = promise
  const clean = () => {
    if (activePromise !== promise) return
    activePromise = null
    activeKey = null
  }
  void promise.then(clean, clean)
  return promise
}
