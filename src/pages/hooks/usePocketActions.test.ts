import { describe, expect, test } from 'bun:test'

async function hookSrc(name: string): Promise<string> {
  return Bun.file(new URL(`./${name}`, import.meta.url)).text()
}

describe('usePocketActions hook (#444)', () => {
  test('hook file exists and exports usePocketActions', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('export function usePocketActions')
  })

  test('owns confirm dialog state (savePhase, oldestLabel, snapshotOldestId)', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('savePhase')
    expect(src).toContain('oldestLabel')
    expect(src).toContain('snapshotOldestId')
  })

  test('owns pocket state (pocketRemoved, saveError)', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('pocketRemoved')
    expect(src).toContain('saveError')
  })

  test('owns leavingRef latch for double-tap prevention', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('leavingRef')
    expect(src).toContain('if (leavingRef.current) return')
  })

  test('exports commitSave callback with addToPocket', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('commitSave')
    expect(src).toContain('addToPocket')
    expect(src).toContain("result.duplicate ? 'already' : 'saved'")
  })

  test('exports goHome callback with navigation state', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('goHome')
    expect(src).toContain("nav('/', { state: { pocketSaved: note } })")
  })

  test('exports cancelConfirm callback', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('cancelConfirm')
    expect(src).toContain("setSavePhase('idle')")
  })

  test('exports onSavePress with needsReplaceOldestConfirm check', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('onSavePress')
    expect(src).toContain('needsReplaceOldestConfirm')
    expect(src).toContain('listPocketStored')
    expect(src).toContain('pocketEntryId')
  })

  test('exports onConfirmReplace with decideConfirmReCheck TOCTOU guard', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('onConfirmReplace')
    expect(src).toContain('decideConfirmReCheck')
    expect(src).toContain("decision === 'duplicate'")
    expect(src).toContain("decision === 'refresh'")
  })

  test('exports onManualRemove callback', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('onManualRemove')
    expect(src).toContain('removeFromPocket')
  })

  test('manual remove checks persistence before clearing Pocket state', async () => {
    const src = await hookSrc('usePocketActions.ts')
    expect(src).toContain('const remaining = removeFromPocket(pocketId)')
    expect(src).toContain('if (remaining === null)')
    expect(src).toContain("setSaveError(t('play.couldNotUpdatePocket'))")
  })

  test('EndCard.tsx imports and uses usePocketActions', async () => {
    const src = await Bun.file(new URL('../endcard/EndCard.tsx', import.meta.url)).text()
    expect(src).toContain("from '../hooks/usePocketActions'")
    expect(src).toContain('usePocketActions(')
  })

  test('EndCard.tsx no longer contains inline pocket action callbacks', async () => {
    const src = await Bun.file(new URL('../endcard/EndCard.tsx', import.meta.url)).text()
    expect(src).not.toContain('const commitSave = useCallback')
    expect(src).not.toContain('const onSavePress = useCallback')
    expect(src).not.toContain('const onConfirmReplace = useCallback')
    expect(src).not.toContain('const onManualRemove = useCallback')
    expect(src).not.toContain('const goHome = useCallback')
    expect(src).not.toContain('leavingRef = useRef')
  })
})
