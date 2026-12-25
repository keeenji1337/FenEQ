// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'

type Props = Pick<JSX.IntrinsicElements['div'], 'class' | 'aria-label'> & { as?: 'nav' | 'div'; children: ComponentChildren; /** What to keep in sight. */ at: string; watch: readonly unknown[] }

/** May be longer than the window: fades where there is more of it, and moves sideways with the wheel. */
export function Scroller({ as: Tag = 'div', children, at, watch, ...rest }: Props) {
  const root = useRef<HTMLElement>(null)
  const fade = () => {
    const el = root.current
    // Its size may be told once more when it is already off the page.
    if (!el) return
    el.classList.toggle('more-left', el.scrollLeft > 1)
    el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    el.classList.toggle('more-up', el.scrollTop > 1)
    el.classList.toggle('more-down', el.scrollTop + el.clientHeight < el.scrollHeight - 1)
  }
  useEffect(() => {
    const el = root.current!
    // A smaller window must not put the chosen one out of sight.
    const seen = new ResizeObserver(() => show())
    seen.observe(el)
    // The page would not let a plain listener stop its own scrolling.
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1 || !e.deltaY) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      seen.disconnect()
      el.removeEventListener('wheel', wheel)
    }
  }, [])
  const show = () => {
    root.current?.querySelector(at)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    fade()
  }
  // Before anything inside begins to slide: on its way, it is seen where it no longer is.
  useLayoutEffect(show, watch)
  // Something may have been added, renamed or taken away.
  useEffect(fade)
  // Letters of another font are wider, and the chosen one would be pushed out of sight.
  useEffect(() => void document.fonts.ready.then(show), [])
  return (
    <Tag {...(rest as object)} ref={root as never} onScroll={fade}>
      {children}
    </Tag>
  )
}
