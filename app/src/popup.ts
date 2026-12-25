// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { RefObject } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'

/** Calls `close` on Escape and on a press anywhere else, while `open`. */
export function useAway(root: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && close()
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape)
    }
  }, [open])
}

/** A menu that closes on Escape and on a press anywhere else. */
export function usePopup(onClose?: () => void) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const close = () => {
    // What had the focus goes away with the menu, and the keyboard would be left with nothing.
    if (root.current?.contains(document.activeElement)) root.current.querySelector('button')?.focus()
    setOpen(false)
    onClose?.()
  }
  useAway(root, open, close)
  return { open, root, close, toggle: () => (open ? close() : setOpen(true)) }
}
