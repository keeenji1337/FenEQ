// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'preact/hooks'
import { clamp } from './sound'

/** Where something stands in its row, px. */
export interface Place {
  left: number
  width: number
}

/** The place the one from `from` would take, moved `by` px: a neighbour gives way once it is half covered. */
export function landing(places: readonly Place[], from: number, by: number) {
  const { left, width } = places[from]!
  const middles = places.map((p) => p.left + p.width / 2)
  return from + middles.filter((m, i) => i > from && left + by + width > m).length - middles.filter((m, i) => i < from && left + by < m).length
}

export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const rest = list.filter((_, i) => i !== from)
  rest.splice(to, 0, list[from]!)
  return rest
}

interface Drag {
  from: number
  to: number
  by: number
  /** What the others leave free for it, px. */
  room: number
}

/** A press that moves less than this is a click, px. */
const SHAKE = 6
/** This close to the end of a row, px, the row starts to scroll. */
const EDGE = 44

/** Puts the children of a scrolling row in another order by dragging them. */
export function useSorting(commit: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const stop = useRef(() => {})
  /** Something has just been dropped. The browser will take it for a click. */
  const dropped = useRef(false)
  useEffect(() => () => stop.current(), [])

  const grab = (from: number) => (e: PointerEvent) => {
    if (e.button !== 0) return
    stop.current()
    // The last one may have ended outside of the window, where nobody saw the button go up.
    dropped.current = false
    const item = e.currentTarget as HTMLElement
    const row = item.parentElement!
    const all = [...row.children] as HTMLElement[]
    const places = all.map((el) => ({ left: el.offsetLeft, width: el.offsetWidth }))
    const [first, last, own] = [places[0]!, places[places.length - 1]!, places[from]!]
    const room = own.width + (places[1] ? places[1].left - first.left - first.width : 0)
    const start = { x: e.clientX, scroll: row.scrollLeft }
    let [x, frame, to, held] = [e.clientX, 0, from, false]

    const place = () => {
      // Further than its row it would only make the row longer.
      const by = clamp(x - start.x + row.scrollLeft - start.scroll, first.left - own.left, last.left + last.width - own.left - own.width)
      to = landing(places, from, by)
      setDrag({ from, to, by, room })
    }
    const scroll = () => {
      const { left, right } = row.getBoundingClientRect()
      const pull = Math.min(0, x - left - EDGE) + Math.max(0, x - right + EDGE)
      const before = row.scrollLeft
      if (pull) row.scrollLeft += clamp(pull / 4, -12, 12)
      if (row.scrollLeft !== before) place()
      frame = requestAnimationFrame(scroll)
    }
    const move = (ev: PointerEvent) => {
      x = ev.clientX
      if (!held) {
        if (Math.abs(x - start.x) < SHAKE) return
        held = dropped.current = true
        window.addEventListener('pointerup', () => setTimeout(() => (dropped.current = false)), { once: true })
        item.setPointerCapture(ev.pointerId)
        frame = requestAnimationFrame(scroll)
      }
      place()
    }
    const drop = () => {
      const seen = item.getBoundingClientRect().left
      stop.current()
      if (!held) return
      if (to !== from) commit(from, to)
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
      // From the hand to its new place.
      requestAnimationFrame(() => item.animate([{ transform: `translateX(${seen - item.getBoundingClientRect().left}px)` }, { transform: 'none' }], { duration: 150, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' }))
    }
    const leave = () => stop.current()
    const escape = (ev: KeyboardEvent) => ev.key === 'Escape' && leave()
    const listeners = [['pointermove', move], ['pointerup', drop], ['pointercancel', leave], ['blur', leave], ['keydown', escape]] as const
    stop.current = () => {
      stop.current = () => {}
      cancelAnimationFrame(frame)
      for (const [name, listener] of listeners) window.removeEventListener(name, listener as EventListener)
      setDrag(null)
    }
    for (const [name, listener] of listeners) window.addEventListener(name, listener as EventListener)
  }

  /** How far each of them stands from its place now, px. */
  const shift = (i: number) => {
    if (!drag) return 0
    const { from, to, by, room } = drag
    if (i === from) return by
    return i > from && i <= to ? -room : i < from && i >= to ? room : 0
  }
  return { grab, shift, held: drag?.from ?? -1, isClick: () => !dropped.current }
}
