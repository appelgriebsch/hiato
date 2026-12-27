import { useEffect, useRef } from 'react'
import { primeSpeechVoices, unlockSpeechGesture } from '@/lib/speech'

type PlayMode = 'daily' | 'practice' | 'pocket'

/**
 * Primes speech voices on mount and unlocks speech on the first user gesture.
 * Daily + practice only — pocket never speaks.
 *
 * The EndCard speak control must not touch speechSynthesis until its click
 * calls speakLemma. Unlock is prime-only (no platform speak). No timer and
 * no promise before speak().
 */
export function useSpeechPrime(mode: PlayMode) {
  /** Latched after unlockSpeechGesture returns true (prime succeeded). */
  const speechGestureRef = useRef(false)

  useEffect(() => {
    if (mode === 'pocket') return
    primeSpeechVoices()
    const onPointerDown = (event: PointerEvent) => {
      if (speechGestureRef.current) return
      const raw = event.target
      const el =
        raw instanceof Element
          ? raw
          : raw instanceof Node
            ? raw.parentElement
            : null
      // Speak tap: do not prime. speak() has to be first in this gesture.
      if (el?.closest('[data-endcard-speak]')) return
      // Latch only when prime unlock succeeds (synth present). Failed
      // unlock leaves the ref false so a later tap retries.
      if (unlockSpeechGesture()) {
        speechGestureRef.current = true
      }
      primeSpeechVoices()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [mode])

  return { speechGestureRef }
}
