// @vitest-environment jsdom
//
// t16j polish: the drop overlay says which project the files go to, how many
// there are, that each is hashed, and that nothing happens before a confirm.

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { I18nProvider, useI18n } from '../src/renderer/src/i18n'
import { EvidenceDropOverlay, draggedFileCount } from '../src/renderer/src/components/EvidenceDropOverlay'

afterEach(cleanup)

function Host({ count }: { count: number }): JSX.Element {
  const { t } = useI18n()
  return <EvidenceDropOverlay project="Acme-Q3" count={count} t={t} />
}

describe('the evidence drop overlay', () => {
  it('names the project, the count and the hash', () => {
    render(<I18nProvider><Host count={3} /></I18nProvider>)
    const overlay = screen.getByTestId('evidence-drop-overlay')
    expect(overlay.textContent).toMatch(/Acme-Q3/)
    expect(screen.getByTestId('evidence-drop-detail').textContent).toMatch(/3/)
    expect(overlay.textContent).toMatch(/SHA-256/)
    // It shows; it does not take the drop.
    expect(overlay.className).toContain('pointer-events-none')
  })

  it('leaves the count out when the drag does not say it', () => {
    render(<I18nProvider><Host count={0} /></I18nProvider>)
    expect(screen.getByTestId('evidence-drop-detail').textContent).toMatch(/^(RedLog computes each file’s SHA-256 and asks you to confirm first\.|RedLog 會計算每個檔案的 SHA-256，並先請你確認。)$/)
  })

  it('counts files, not the other things a drag carries', () => {
    const items = [{ kind: 'file' }, { kind: 'string' }, { kind: 'file' }] as unknown as DataTransferItemList
    expect(draggedFileCount({ items })).toBe(2)
    expect(draggedFileCount(null)).toBe(0)
  })
})
