// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'preact/hooks'
import { LookMenu } from './LookMenu'
import { Offer } from './Offer'
import { PresetStrip } from './PresetPicker'
import { IconSwitch } from './Switch'
import { nameOf, whereOf } from './sites'
import { chosen, current, currentRow, original, ownSound, playOriginal, rows, separable, setOwnSound, startConnecting, tabOf, trouble, within } from './state'

export function Header() {
  const row = currentRow.value
  if (!row) return null
  const tab = tabOf(chosen.value)
  const name = nameOf(row, rows.value)
  return (
    <header>
      {/* What is about the application stands by its name, what is about the window in its corner, and what is about the sound under them. */}
      <div class="top" data-tauri-drag-region="deep">
        <IconSwitch row={row} name={name} />
        <div class="heading">
          <h1 class="clip" data-tip={tab?.title} data-full={row.title}>{name}</h1>
          {trouble.value === null ? <p class="where">{whereOf(row, rows.value)}</p> : <p class="trouble" data-tip={trouble.value}>{trouble.value}</p>}
        </div>
        {separable(row) && (
          <button type="button" class="line apart" onClick={() => startConnecting(row.id)}>
            Вкладки отдельно
          </button>
        )}
        {tab && within.value === null && (
          <div role="group" aria-label="На что действует" class="scope">
            <button type="button" aria-pressed={ownSound(tab)} onClick={() => setOwnSound(tab, true)}>
              Эта вкладка
            </button>
            <button type="button" aria-pressed={!ownSound(tab)} onClick={() => setOwnSound(tab, false)}>
              Весь сайт
            </button>
          </div>
        )}
        <Offer />
        <LookMenu />
      </div>
      <div class="sounds">
        <PresetStrip />
        <Original />
      </div>
    </header>
  )
}

/** A press shorter than this leaves the original playing until the next one. */
const CLICK = 350
const holds = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter'

/** Hold it to compare, or click it and click again. */
function Original() {
  const button = useRef<HTMLButtonElement>(null)
  const pressed = useRef<number | null>(null)
  const press = () => {
    if (pressed.current !== null) return
    if (original.value) return playOriginal(false)
    pressed.current = Date.now()
    playOriginal(true)
  }
  const release = (over: boolean) => {
    if (pressed.current === null) return
    const short = Date.now() - pressed.current < CLICK
    pressed.current = null
    if (!short || !over) playOriginal(false)
  }
  useEffect(() => {
    // Releasing the button outside the window must not leave the original playing.
    const up = (e: PointerEvent) => release(e.composedPath().includes(button.current!))
    // Clicked and forgotten, it would play for hours behind a game.
    const away = () => {
      pressed.current = null
      playOriginal(false)
    }
    window.addEventListener('pointerup', up)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('blur', away)
      playOriginal(false)
    }
  }, [])
  return (
    <button
      ref={button}
      type="button"
      class="line original"
      data-tip="Звук без обработки, чтобы сравнить"
      aria-pressed={original.value}
      disabled={!current.value?.on}
      onPointerDown={(e) => e.button === 0 && press()}
      onKeyDown={(e) => {
        if (!holds(e)) return
        // Otherwise the browser would add a click of its own.
        e.preventDefault()
        if (!e.repeat) press()
      }}
      onKeyUp={(e) => holds(e) && release(true)}
      onBlur={() => release(false)}
    >
      Как было
    </button>
  )
}
