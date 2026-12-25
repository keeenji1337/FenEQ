// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Scroller } from './Scroller'
import { useAway, usePopup } from './popup'
import { SAMPLE_RATE, toHz } from './scale'
import { type Sound, clamp, depthBands, response } from './sound'
import { moved, useSorting } from './sorting'
import { arrangePresets, current, deletePreset, isFixed, missing, overwritePreset, owner, renamePreset, restoreBuiltIn, savePreset, shelf, taken, usePreset } from './state'

const STEPS = 40
const HZ = Array.from({ length: STEPS + 1 }, (_, i) => Math.min(toHz(i / STEPS), 23_900))
const drawn = new WeakMap<Sound, string>()
/** The curve of a preset in a box of 60 by 30. */
function outline(sound: Sound) {
  let path = drawn.get(sound)
  if (path === undefined) {
    const parts = [...sound.bands, ...depthBands(sound.depth)].map((band) => response(band, HZ, SAMPLE_RATE))
    path = HZ.map((_, i) => `${i ? 'L' : 'M'}${(2 + i * 1.4).toFixed(1)} ${Math.min(28, Math.max(2, 15 - parts.reduce((sum, p) => sum + p[i]!, 0) * 0.45)).toFixed(1)}`).join('')
    drawn.set(sound, path)
  }
  return path
}
const Outline = ({ sound }: { sound: Sound }) => (
  <svg aria-hidden="true" class="outline" viewBox="0 0 60 30">
    <path d={outline(sound)} />
  </svg>
)

/** Where a menu was asked for, and about which preset. Without a name it is about the sound as it is now. */
interface Asked {
  name: string | null
  x: number
  y: number
}

/** Every preset at a glance. A press chooses, a drag puts it elsewhere, the right button has the rest. */
export function PresetStrip() {
  const source = current.value!
  const all = shelf.value
  const [asked, setAsked] = useState<Asked | null>(null)
  const { grab, shift, held, isClick } = useSorting((from, to) => arrangePresets(moved(shelf.value, from, to).map((p) => p.name)))
  const ask = (name: string | null) => (e: MouseEvent) => {
    e.preventDefault()
    setAsked({ name, x: e.clientX, y: e.clientY })
  }
  // The menu offers to save the sound of one application, and must not do it with another's.
  useEffect(() => setAsked(null), [owner.value])
  const about = (name: string | null) => (asked && asked.name === name ? 'asked' : '')
  return (
    <div role="group" aria-label="Готовый звук" class={`strip ${held === -1 ? '' : 'sorting'}`}>
      <Scroller class="scroll" at="[aria-pressed=true]" watch={[source.preset, source.changed]}>
        {all.map((preset, i) => (
          <button
            key={preset.name}
            type="button"
            class={`quiet preset ${i === held ? 'held' : ''} ${about(preset.name)}`}
            aria-pressed={!source.changed && preset.name === source.preset}
            data-full={preset.name}
            style={{ transform: shift(i) ? `translateX(${shift(i)}px)` : undefined }}
            onPointerDown={grab(i)}
            onClick={() => isClick() && usePreset(preset)}
            onContextMenu={ask(preset.name)}
          >
            <Outline sound={preset.sound} />
            <span class="clip">{preset.name}</span>
          </button>
        ))}
      </Scroller>
      {source.changed && (
        <button type="button" class={`quiet preset ${about(null)}`} aria-pressed onContextMenu={ask(null)}>
          <Outline sound={source.sound} />
          <span class="clip">Свой</span>
        </button>
      )}
      <More />
      {asked && <PresetMenu key={`${asked.name} ${asked.x} ${asked.y}`} {...asked} close={() => setAsked(null)} />}
    </div>
  )
}

/** The preset that was adjusted, if it can take the changes in. */
const origin = () => {
  const { changed, preset } = current.value!
  return changed && taken(preset) && !isFixed(preset) ? preset : null
}

/** A menu at the pointer. */
function PresetMenu({ name, x, y, close }: Asked & { close: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [naming, setNaming] = useState(false)
  useAway(root, true, close)
  useEffect(() => {
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [])
  useLayoutEffect(() => {
    const el = root.current!
    el.style.left = `${clamp(x, 8, innerWidth - el.offsetWidth - 8)}px`
    el.style.top = `${clamp(y, 8, innerHeight - el.offsetHeight - 8)}px`
    if (!naming) el.querySelector('button')?.focus()
  }, [naming])
  const then = (act: () => void) => () => {
    act()
    close()
  }
  const into = origin()
  return (
    <div ref={root} role="group" aria-label={name === null ? 'Свой звук' : `Шаблон «${name}»`} class="menu at-pointer">
      {name === null ? (
        naming ? (
          <NameForm start="" done={named(savePreset, close)} action="Сохранить" />
        ) : (
          <>
            {into !== null && <Item act={then(() => overwritePreset(into))}>Сохранить в «{into}»</Item>}
            <Item act={() => setNaming(true)}>Сохранить как…</Item>
          </>
        )
      ) : isFixed(name) ? (
        <p>Это звук без изменений, поэтому его нельзя удалить или переименовать</p>
      ) : naming ? (
        <NameForm start={name} unique done={named((to) => renamePreset(name, to), close)} action="Готово" />
      ) : (
        <>
          <Item act={() => setNaming(true)}>Переименовать</Item>
          <Item act={then(() => overwritePreset(name))} off={!current.value!.changed && current.value!.preset === name}>
            Заменить текущим звуком
          </Item>
          <Item act={then(() => deletePreset(name))}>Удалить</Item>
        </>
      )}
    </div>
  )
}
/** What to do with the name, and then with the menu. */
const named = (act: (name: string) => void, close: () => void) => (name: string) => {
  act(name)
  close()
}

const Item = ({ act, off = false, children }: { act: () => void; off?: boolean; children: ComponentChildren }) => (
  <button type="button" class="quiet clip" disabled={off} onClick={act}>
    {children}
  </button>
)

/** Asks for a name. A `unique` one must not belong to another preset. */
function NameForm({ start, unique = false, action, done }: { start: string; unique?: boolean; action: string; done: (name: string) => void }) {
  const [name, setName] = useState(start)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.select(), [])
  const clean = name.trim()
  const busy = unique && clean !== start && taken(clean)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (clean && !busy) done(clean)
      }}
    >
      <input ref={field} aria-label="Название" placeholder="Название" maxLength={40} value={name} onInput={(e) => setName(e.currentTarget.value)} />
      <button type="submit" class="primary" disabled={!clean || busy}>
        {action}
      </button>
      {busy && <p role="alert">Такой шаблон уже есть</p>}
    </form>
  )
}

/** Saving under a name, and a way to get rid of the chosen one. */
function More() {
  const [naming, setNaming] = useState(false)
  const { open, root, close, toggle } = usePopup(() => setNaming(false))
  // It is about the application it was opened for.
  useEffect(close, [owner.value])
  const { changed, preset } = current.value!
  const into = origin()
  const then = (act: () => void) => () => {
    act()
    close()
  }

  return (
    <div class="popup" ref={root}>
      <button type="button" class="quiet more" aria-label="Сохранить или удалить шаблон" data-tip={open ? undefined : 'Сохранить или удалить шаблон'} aria-expanded={open} onClick={toggle}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" stroke="currentColor" stroke-width="3" stroke-linecap="round">
          <path d="M3 10h.01M10 10h.01M17 10h.01" />
        </svg>
      </button>
      {open && (
        <div class="menu">
          {!changed && taken(preset) && !isFixed(preset) && <Item act={then(() => deletePreset(preset))}>Удалить «{preset}»</Item>}
          {into !== null && <Item act={then(() => overwritePreset(into))}>Сохранить в «{into}»</Item>}
          {naming ? <NameForm start="" done={named(savePreset, close)} action="Сохранить" /> : <Item act={() => setNaming(true)}>Сохранить как…</Item>}
          {missing.value && <Item act={then(restoreBuiltIn)}>Вернуть готовые шаблоны</Item>}
        </div>
      )}
    </div>
  )
}
