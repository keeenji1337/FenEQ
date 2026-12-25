// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import { useEffect, useState } from 'preact/hooks'
import { placeOf, reshaped, standing } from './line'
import { usePopup } from './popup'
import { fromOctaves, octaves } from './scale'
import { type BandKind, FREQ, GAIN, MAX_BANDS, clamp, isCut } from './sound'
import { addBand, current, moveBand, point, removeBand, selected } from './state'

const KINDS: readonly [BandKind, string, string, string][] = [
  ['bell', 'Горка', 'Меняет звук только рядом с точкой', 'M1 14c8 0 8-12 13-12s5 12 13 12'],
  ['lowShelf', 'Всё слева', 'Точка двигает сразу всё, что левее', 'M1 3h8c6 0 5 10 11 10h7'],
  ['highShelf', 'Всё справа', 'Точка двигает сразу всё, что правее', 'M1 13h7c6 0 5-10 11-10h8'],
  ['lowCut', 'Срез слева', 'Убирает всё, что левее точки', 'M2 15C6 5 9 4 15 4h12'],
  ['highCut', 'Срез справа', 'Убирает всё, что правее точки', 'M1 4h12c6 0 9 1 13 11'],
]
/** The shape under the pointer in the menu. The graph shows what it would do. */
export const tried = signal<BandKind | null>(null)
const Shape = ({ path }: { path: string }) => (
  <svg aria-hidden="true" width="26" height="16" viewBox="0 0 28 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d={path} />
  </svg>
)

/** Shelves have a width of their own that cannot be changed. */
const hasWidth = (kind: BandKind) => kind === 'bell' || isCut(kind)
const round = (v: number) => Math.round(v * 10) / 10

export function AddPoint() {
  const full = current.value!.sound.bands.length >= MAX_BANDS
  return (
    <button type="button" class="line add" disabled={full} aria-label={full ? `Больше ${MAX_BANDS} точек нельзя` : 'Добавить точку'} data-tip={full ? `Больше ${MAX_BANDS} точек нельзя` : undefined} onClick={() => addBand(700, 4)}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M9 2v14M2 9h14" />
      </svg>
      Точка
    </button>
  )
}

/** Everything about the chosen point. It has a place of its own above the graph, so it neither covers a point nor has to step aside. */
export function PointBar() {
  const band = selected.value
  const i = point.value
  if (!band) return null
  return (
    <section aria-label="Выбранная точка" class="bar">
      <KindMenu key={i} kind={band.kind} />
      <label class="freq">
        {/* A field per point: the text typed for one must not be left to the next one. */}
        <NumberField key={i} name="Частота, Гц" value={Math.round(placeOf(band))} min={FREQ.min} max={FREQ.max} set={(at) => moveBand(i, (b) => standing(b, { at }))} /> Гц
      </label>
      {!isCut(band.kind) && (
        <label class="gain">
          <NumberField key={i} name="Сила, дБ" value={round(band.gainDb)} min={GAIN.min} max={GAIN.max} step={0.1} set={(gainDb) => moveBand(i, (b) => standing(b, { gainDb }))} /> дБ
        </label>
      )}
      {hasWidth(band.kind) && <WidthField q={band.q} kind={band.kind} />}
      <button type="button" class="quiet remove" onClick={() => removeBand(i)}>
        Удалить
      </button>
    </section>
  )
}

/** What the point does, in words. Pictures alone looked like presets for the whole sound. */
function KindMenu({ kind }: { kind: BandKind }) {
  const { open, root, toggle, close } = usePopup(() => (tried.value = null))
  useEffect(() => () => void (tried.value = null), [])
  const [, name, , path] = KINDS.find(([id]) => id === kind)!
  const [, , hint] = KINDS.find(([id]) => id === (tried.value ?? kind))!
  return (
    <div class="popup shapes" ref={root}>
      <button type="button" class="quiet kind" aria-label={`Что меняет точка: ${name}`} data-tip={open ? undefined : 'Что меняет точка'} aria-expanded={open} onClick={toggle}>
        <Shape path={path} />
        {name}
        <svg aria-hidden="true" width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1 1l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div role="group" aria-label="Что меняет точка" class="menu kinds">
          {KINDS.map(([id, title, about, shape]) => (
            <button
              key={id}
              type="button"
              class="quiet"
              aria-label={`${title}. ${about}`}
              aria-pressed={id === kind}
              onPointerEnter={() => (tried.value = id)}
              onPointerLeave={() => (tried.value = null)}
              onFocus={() => (tried.value = id)}
              onBlur={() => (tried.value = null)}
              onClick={() => {
                if (id !== kind) moveBand(point.value, (b) => reshaped(b, id))
                close()
              }}
            >
              <Shape path={shape} />
              {title}
            </button>
          ))}
          <p>{hint}</p>
        </div>
      )}
    </div>
  )
}

function WidthField({ q, kind }: { q: number; kind: BandKind }) {
  const width = octaves(q)
  // An eighth of an octave at the left end, four octaves at the right one.
  const share = clamp(((Math.log2(width) + 3) / 5) * 100, 0, 100)
  return (
    <label class="width" data-tip={isCut(kind) ? 'Насколько резко убирать' : 'Чем шире, тем больше линии двигает точка'}>
      {isCut(kind) ? 'Плавность' : 'Ширина горки'}
      <input
        class="slider"
        type="range"
        min="0"
        max="100"
        value={share}
        style={{ '--share': `${share}%` }}
        onInput={(e) => {
          const next = fromOctaves(2 ** ((e.currentTarget.valueAsNumber / 100) * 5 - 3))
          moveBand(point.value, () => ({ q: next }))
        }}
      />
    </label>
  )
}

interface NumberFieldProps {
  value: number
  min: number
  max: number
  step?: number
  name: string
  set: (value: number) => void
}

/** Typing "1" on the way to "1200" must not move the point, so the number is taken on Enter or on leaving. */
function NumberField({ value, min, max, step = 1, name, set }: NumberFieldProps) {
  const written = String(value).replace('.', ',').replace('-', '−')
  const [text, setText] = useState(written)
  useEffect(() => setText(written), [written])
  const accept = () => {
    // Rounded for reading, it is not what the point really has.
    if (text === written) return
    const typed = Number(text.replace(',', '.').replace('−', '-'))
    if (text.trim() === '' || !Number.isFinite(typed)) return setText(written)
    const next = clamp(typed, min, max)
    // Out of range and already at the limit: nothing changes, but the text must.
    setText(written)
    if (next !== value) set(next)
  }
  return (
    <input
      class="number"
      type="text"
      inputMode="decimal"
      aria-label={name}
      value={text}
      onInput={(e) => setText(e.currentTarget.value)}
      onBlur={accept}
      onKeyDown={(e) => {
        const by = { ArrowUp: step, ArrowDown: -step }[e.key]
        if (e.key === 'Enter') accept()
        else if (e.key === 'Escape') setText(written)
        else if (by !== undefined) {
          e.preventDefault()
          set(clamp(Math.round((value + by * (e.shiftKey ? 10 : 1)) * 10) / 10, min, max))
        }
      }}
    />
  )
}
