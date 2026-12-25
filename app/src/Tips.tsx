// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { clamp } from './sound'

/** How long the pointer rests before something is explained, ms. */
const PATIENCE = 450
/** From the tip to what it is about, and to the edges of the window, px. */
const AWAY = 8

interface Tip {
  text: string
  about: DOMRect
  /** To the right, not under. */
  beside?: boolean
}

/** `data-tip` explains. `data-full` is a name, said only when it did not fit. `data-name` is that of a bare icon in the column. */
function tipOf(el: HTMLElement): Tip | null {
  const { tip, full, name } = el.dataset
  const about = el.getBoundingClientRect()
  if (name) return { text: name, about, beside: true }
  if (tip) return { text: tip, about }
  const label = el.matches('.clip') ? el : el.querySelector('.clip')
  return full && label && label.scrollWidth > label.clientWidth ? { text: full, about } : null
}

/** Short explanations in the look of the window. Those of Windows are white boxes from another world. */
export function Tips() {
  const [tip, setTip] = useState<Tip | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let timer = 0
    let over: HTMLElement | null = null
    const hide = () => {
      clearTimeout(timer)
      over = null
      setTip(null)
    }
    const look = (e: PointerEvent) => {
      const next = (e.target as Element).closest<HTMLElement>('[data-tip], [data-full], [data-name]')
      if (next === over) return
      hide()
      // Something is being dragged across.
      if (!next || e.buttons) return
      over = next
      // An explanation can wait. Without its name an icon is a riddle.
      if (next.dataset.name) return setTip(tipOf(next))
      timer = window.setTimeout(() => next.isConnected && setTip(tipOf(next)), PATIENCE)
    }
    const gone = (e: PointerEvent) => !e.relatedTarget && hide()
    // Pressed, scrolled or typed: the hint has done its job.
    const done = ['pointerdown', 'wheel', 'keydown', 'blur'] as const
    document.addEventListener('pointerover', look)
    document.addEventListener('pointerout', gone)
    for (const name of done) window.addEventListener(name, hide, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerover', look)
      document.removeEventListener('pointerout', gone)
      for (const name of done) window.removeEventListener(name, hide, { capture: true })
    }
  }, [])
  useLayoutEffect(() => {
    const el = box.current
    if (!tip || !el) return
    const { offsetWidth: w, offsetHeight: h } = el
    const { left, right, width, top, bottom, height } = tip.about
    if (tip.beside) {
      el.style.left = `${right + AWAY}px`
      el.style.top = `${clamp(top + height / 2 - h / 2, AWAY, innerHeight - h - AWAY)}px`
      return
    }
    const under = bottom + AWAY + h <= innerHeight - AWAY
    el.style.left = `${clamp(left + width / 2 - w / 2, AWAY, innerWidth - w - AWAY)}px`
    el.style.top = `${under ? bottom + AWAY : top - AWAY - h}px`
  }, [tip])
  return tip && (
    <div ref={box} role="tooltip" class="hover-tip">
      {tip.text}
    </div>
  )
}
