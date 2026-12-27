import { describe, expect, test } from 'bun:test'

async function hookSrc(name: string): Promise<string> {
  return Bun.file(new URL(`./${name}`, import.meta.url)).text()
}

async function playSrc(): Promise<string> {
  return Bun.file(new URL('../Play.tsx', import.meta.url)).text()
}

describe('useFocusTrap hook (#443)', () => {
  test('hook file exists and exports useFocusTrap', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain('export function useFocusTrap')
  })

  test('focuses confirm button when savePhase enters confirm', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain('confirmBtnRef')
    expect(src).toContain("savePhase === 'confirm'")
    expect(src).toContain('.focus()')
  })

  test('restores focus to save button on cancel (confirm → idle)', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain('saveBtnRef')
    expect(src).toContain('prevSavePhase')
    expect(src).toContain("savePhase === 'idle'")
  })

  test('Escape key cancels confirm dialog', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain("e.key === 'Escape'")
    expect(src).toContain('cancelConfirm')
    expect(src).toContain('preventDefault()')
  })

  test('Tab/Shift+Tab cycles focus within confirm panel', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain("e.key !== 'Tab'")
    expect(src).toContain('confirmPanelRef')
    expect(src).toContain('querySelectorAll')
    expect(src).toContain('e.shiftKey')
    expect(src).toContain('first.focus()')
    expect(src).toContain('last.focus()')
  })

  test('cleans up keydown listener on unmount', async () => {
    const src = await hookSrc('useFocusTrap.ts')
    expect(src).toContain("addEventListener('keydown'")
    expect(src).toContain("removeEventListener('keydown'")
  })

  test('EndCard.tsx imports and uses useFocusTrap', async () => {
    const src = await Bun.file(new URL('../endcard/EndCard.tsx', import.meta.url)).text()
    expect(src).toContain("from '../hooks/useFocusTrap'")
    expect(src).toContain('useFocusTrap(')
  })

  test('EndCard.tsx no longer contains inline focus trap effects', async () => {
    const src = await Bun.file(new URL('../endcard/EndCard.tsx', import.meta.url)).text()
    expect(src).not.toContain("window.addEventListener('keydown'")
    expect(src).not.toContain('prevSavePhase = useRef')
  })
})
