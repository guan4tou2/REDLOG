// @vitest-environment jsdom
//
// B9: an empty state whose action has a global shortcut draws the key inside
// its button, and says it through aria-keyshortcuts rather than reading it.

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Image } from '@phosphor-icons/react'
import { EmptyState } from '../src/renderer/src/components/EmptyState'
import { ariaKeys, Kbd } from '../src/renderer/src/components/Kbd'

afterEach(cleanup)

it('draws the shortcut in the empty state button and names it for assistive technology', () => {
  render(<EmptyState icon={Image} title="No screenshots" reason="Nothing captured yet"
    action={{ label: 'Capture now', onClick: vi.fn(), accelerator: 'CommandOrControl+Shift+2' }} />)
  const button = screen.getByRole('button')
  const kbd = button.querySelector('kbd')!
  expect(kbd.getAttribute('aria-hidden')).toBe('true')
  expect(kbd.textContent).toMatch(/^(⌘⇧2|Ctrl\+Shift\+2)$/)
  expect(button.getAttribute('aria-keyshortcuts')).toMatch(/^(Meta|Control)\+Shift\+2$/)
  // The accessible name is the action, not the action plus its key.
  expect(screen.getByRole('button', { name: 'Capture now' })).toBe(button)
})

it('draws no key when the action has none', () => {
  render(<EmptyState icon={Image} title="t" reason="r" action={{ label: 'Clear', onClick: vi.fn() }} />)
  expect(screen.getByRole('button').querySelector('kbd')).toBeNull()
  expect(screen.getByRole('button').hasAttribute('aria-keyshortcuts')).toBe(false)
})

it('spells the modifier the DOM way', () => {
  expect(ariaKeys('CommandOrControl+Shift+M')).toMatch(/^(Meta|Control)\+Shift\+M$/)
  render(<Kbd accelerator="CommandOrControl+Shift+M" />)
  expect(document.querySelector('kbd')!.textContent).toMatch(/^(⌘⇧M|Ctrl\+Shift\+M)$/)
})
