// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { Icon, tintOf } from './Icon'
import { Scroller } from './Scroller'
import { Switch } from './Switch'
import type { Target } from './backend'
import { useFrame } from './living'
import { nameOf, shortBrowser } from './sites'
import { clamp } from './sound'
import { type Row, browsers, choose, chosen, hide, rows, toggle, working } from './state'

const summary = ({ id, source, open, trouble, within }: Row) => {
  if (within !== null) return `Вместе с ${shortBrowser(within)}`
  if (trouble !== null) return 'Не работает'
  if (!source.on) return 'Без изменений'
  if (!open && id.startsWith('site:') && !browsers.value.length && rows.value.some((r) => r.kind === 'browser' && r.open)) return 'Браузер не подключён'
  return source.changed ? 'Свой звук' : source.preset
}

/** Its tabs are told apart, so it stands with them. */
const parted = (row: Row) => row.kind === 'browser' && browsers.value.includes(row.id)
const titled = (row: Row) => (parted(row) ? `Весь ${shortBrowser(row.title)}` : nameOf(row, rows.value))

interface Group {
  caption: string
  rows: Row[]
}
/** Over the line is what is switched on, whether it sounds now or not. In both parts the tabs go first, then what sounds, then the rest. */
function groups(all: readonly Row[]): Group[] {
  const heads = all.filter((r) => parted(r) && (r.open || all.some((t) => t.browser === r.id)))
  const others = all.filter((r) => r.kind !== 'tab' && !heads.includes(r))
  const line = [...heads.flatMap((browser) => [...all.filter((r) => r.browser === browser.id), browser]), ...others.filter((r) => r.open), ...others.filter((r) => !r.open)]
  const up = (row: Row) => held.value?.get(row.id) ?? working(row)
  return [
    { caption: 'С обработкой', rows: line.filter(up) },
    { caption: 'Без обработки', rows: line.filter((r) => !up(r)) },
  ].filter((group) => group.rows.length)
}

/** The way from an icon to its card may go over the edge of both, ms. */
const GRACE = 120

/** What was switched on, and what was not, when the pointer came to the column. Until it goes away nothing changes places, or the next press would fall on a neighbour. */
const held = signal<ReadonlyMap<Target, boolean> | null>(null)
let letting = 0
const hold = () => {
  clearTimeout(letting)
  held.value ??= new Map(rows.value.map((r) => [r.id, working(r)]))
}
const letGo = () => {
  clearTimeout(letting)
  letting = window.setTimeout(() => (held.value = null), GRACE)
}

/** How long an icon slides to its new place, ms. */
const SLIDE = 220

/** Shows where each of them has gone. */
function useSlides(root: { current: HTMLElement | null }) {
  const places = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    const now = new Map<string, number>()
    for (const el of root.current!.querySelectorAll<HTMLElement>('.source')) {
      const [id, top] = [el.dataset.id!, el.offsetTop + el.parentElement!.offsetTop]
      const was = places.current.get(id)
      now.set(id, top)
      if (was !== undefined && was !== top && !calm) el.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: SLIDE, easing: 'ease-out' })
    }
    places.current = now
  })
}

/** Over the line and under it an icon is another button. Whoever goes by the keyboard must not be thrown out of the column by switching. */
function useFocus(root: { current: HTMLElement | null }) {
  const focused = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const lost = focused.current
    if (!lost || lost.isConnected) return
    focused.current = null
    if (document.activeElement === document.body) root.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(lost.dataset.id!)}"] .pick`)?.focus()
  })
  return (e: FocusEvent) => (focused.current = (e.target as Element).closest<HTMLElement>('.source'))
}

const active = (row: Row) => chosen.value === row.id
const classes = (row: Row) => `${row.kind} ${active(row) ? 'active' : ''} ${working(row) ? 'on' : ''} ${row.trouble !== null && row.within === null ? 'failed' : ''} ${row.open ? '' : 'closed'}`

export function Sources() {
  const root = useRef<HTMLDivElement>(null)
  const focus = useFocus(root)
  useSlides(root)
  // Hidden from under the pointer, the window is not told that it has gone.
  useEffect(() => {
    window.addEventListener('blur', letGo)
    return () => window.removeEventListener('blur', letGo)
  }, [])
  const parts = groups(rows.value)
  return (
    <div ref={root} class="column" onPointerEnter={hold} onPointerMove={hold} onPointerLeave={letGo} onFocusIn={focus}>
      <Scroller as="nav" aria-label="Приложения" class="sources" at=".active" watch={[chosen.value, rows.value.length, parts.findIndex((g) => g.rows.some(active))]}>
        {parts.map((group) => (
          <div role="group" class="group" key={group.caption} aria-label={group.caption}>
            {group.rows.map((row) => (
              <Source key={row.id} row={row} />
            ))}
          </div>
        ))}
      </Scroller>
      <Card />
    </div>
  )
}

/** The icon under the pointer. Its card stays while the pointer is on either of them. */
const pointed = signal<{ id: Target; icon: HTMLElement } | null>(null)
let leaving = 0
const stay = () => clearTimeout(leaving)
const close = () => {
  stay()
  pointed.value = null
}
const leave = () => {
  stay()
  leaving = window.setTimeout(close, GRACE)
}

/** Only an icon. The left button chooses, the right one switches, and the rest is on the card. */
function Source({ row }: { row: Row }) {
  const name = titled(row)
  return (
    <div class={`source ${classes(row)}`} data-id={row.id}>
      <button
        type="button"
        class="pick"
        aria-current={active(row)}
        aria-label={`${name}, ${summary(row)}`}
        onPointerEnter={(e) => {
          // Something is being dragged across.
          if (e.buttons) return
          stay()
          pointed.value = { id: row.id, icon: e.currentTarget }
        }}
        onPointerLeave={leave}
        onClick={() => {
          close()
          choose(row.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          toggle(row)
        }}
        onKeyDown={(e) => e.key === 'Delete' && !row.open && hide(row.id)}
      >
        <Face row={row} name={name} />
      </button>
    </div>
  )
}

/** From the card to the edges of the window, px. */
const AWAY = 8

/** What an icon cannot say, and what can be done with it without choosing it. */
function Card() {
  const box = useRef<HTMLDivElement>(null)
  const at = pointed.value
  const row = at && rows.value.find((r) => r.id === at.id)
  useLayoutEffect(() => {
    if (!at || !box.current) return
    // It may have gone silent and moved to the others that are.
    if (!at.icon.isConnected) return close()
    const [{ right, top, height }, own] = [at.icon.getBoundingClientRect(), box.current.offsetHeight]
    box.current.style.left = `${right}px`
    box.current.style.top = `${clamp(top + height / 2 - own / 2, AWAY, innerHeight - own - AWAY)}px`
  })
  useEffect(() => {
    const press = (e: Event) => !box.current?.contains(e.target as Node) && !pointed.value?.icon.contains(e.target as Node) && close()
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('pointerdown', press)
    window.addEventListener('keydown', escape)
    for (const name of ['wheel', 'blur', 'resize']) window.addEventListener(name, close, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', press)
      window.removeEventListener('keydown', escape)
      for (const name of ['wheel', 'blur', 'resize']) window.removeEventListener(name, close)
      close()
    }
  }, [])
  if (!row) return null
  const name = titled(row)
  return (
    <div ref={box} class="card" role="group" aria-label={name} data-tauri-drag-region="false" onPointerEnter={stay} onPointerLeave={leave}>
      <div>
        <b>{name}</b>
        {/* Where the name is that of a site, this is the page. */}
        {row.kind === 'tab' && row.title !== name && <p>{row.title}</p>}
        {!row.open && <p>Сейчас не звучит</p>}
        <Switch row={row} name={name}>
          Обработка
          <small class={working(row) && row.trouble === null ? 'set' : row.trouble !== null && row.within === null ? 'over' : ''}>{summary(row)}</small>
        </Switch>
        {/* What sounds would only come back. */}
        {!row.open && (
          <button
            type="button"
            class="quiet away"
            onClick={() => {
              close()
              hide(row.id)
            }}
          >
            Убрать из списка
          </button>
        )}
      </div>
    </div>
  )
}

/** The icon breathes with the sound. The little one in the corner is the browser the tab is open in, the dot above says that the sound is being changed. */
function Face({ row, name }: { row: Row; name: string }) {
  const halo = useRef<HTMLSpanElement>(null)
  useFrame(({ loud, calm }) => {
    if (!halo.current) return
    const now = loud.get(row.id) ?? 0
    halo.current.style.transform = `scale(${(1 + (calm ? 0.1 : now * 0.42)).toFixed(3)})`
    halo.current.style.opacity = Math.min(0.55, now * 0.9).toFixed(3)
  })
  const browser = rows.value.find((r) => r.id === row.browser)
  return (
    <span class="face">
      <span ref={halo} class="halo" style={{ background: tintOf(row, name) }} />
      <Icon row={row} name={name} size={40} />
      {browser && (
        <span class="badge">
          <Icon row={browser} name={browser.title} size={15} />
        </span>
      )}
      <span class="state" />
    </span>
  )
}
