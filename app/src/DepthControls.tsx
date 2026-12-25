// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'preact/hooks'
import { type Control, DEPTH, EDGES, hovered } from './depth'
import { PICTURES, type Moment, crest, energy } from './pictures'
import { glide, useFrame } from './living'
import { toX } from './scale'
import type { Sound } from './sound'
import { current, original, overDb, owner, updateSound } from './state'

const valueOf = (sound: Sound, { key }: Control) => Math.round(sound.depth[key] * 100)
const enter = ({ key }: Control) => () => (hovered.value = key)
const leave = () => (hovered.value = null)

interface GripProps {
  id: string
  /** From 0 to 100. */
  value: number
  onShare: (share: number) => void
  vertical?: boolean | undefined
  onFocus?: () => void
  onBlur?: () => void
  /** What is read aloud in place of the number. */
  said?: string
  hint?: string
}

/** Covers the whole block, so that it can be grabbed anywhere. */
const Grip = ({ id, value, onShare, vertical, onFocus, onBlur, said, hint }: GripProps) => (
  <input
    key={owner.value}
    id={id}
    class={`grip ${vertical ? 'vertical' : ''}`}
    type="range"
    min="0"
    max="100"
    value={value}
    onInput={(e) => onShare(e.currentTarget.valueAsNumber / 100)}
    onFocus={onFocus}
    onBlur={onBlur}
    aria-valuetext={said}
    data-tip={hint}
  />
)

function DepthGrip({ control, vertical = false }: { control: Control; vertical?: boolean }) {
  const { key } = control
  useEffect(() => leave, [owner.value])
  return (
    <Grip
      id={key}
      vertical={vertical}
      value={valueOf(current.value!.sound, control)}
      onShare={(share) => updateSound((s) => ({ depth: { ...s.depth, [key]: share } }))}
      onFocus={enter(control)}
      onBlur={leave}
    />
  )
}

/** From pressing down softly to cutting flat, for what is over the full scale. */
function Hardness({ vertical = false }: { vertical?: boolean }) {
  const value = Math.round(current.value!.sound.limit * 100)
  return (
    <div class={`hardness ${vertical ? 'upright' : ''}`} style={{ '--share': `${value}%` }}>
      <span class="ends" aria-hidden="true">
        <span>Мягко</span>
        <span>Жёстко</span>
      </span>
      <span class={vertical ? 'fill' : 'rail'}>{!vertical && <span />}</span>
      <Grip
        id="limit"
        vertical={vertical}
        value={value}
        onShare={(limit) => updateSound(() => ({ limit }))}
        said={value === 0 ? 'Мягко' : value === 100 ? 'Жёстко' : `${value} из 100`}
        hint={vertical ? 'Ниже чище, выше сильнее и с хрипом' : 'Левее чище, правее сильнее и с хрипом'}
      />
    </div>
  )
}

function Over() {
  const over = current.value!.on && !original.value ? Math.round(overDb.value) : 0
  return <span class={`over ${over ? '' : 'none'}`}>{over ? `+${over} дБ` : 'нет'}</span>
}

/** View 1: what each control does is seen in its picture. */
export function Blocks() {
  const { sound } = current.value!
  const paths = useRef<Record<string, SVGPathElement | null>>({})
  const clock = useRef(0)
  const over = useRef(0)
  useFrame(({ tenths, calm, dt }) => {
    const source = current.peek()
    if (!source) return
    const live = source.on && !original.peek()
    // Without sound nothing moves.
    if (!calm && energy(tenths, 20, 20_000) > 0) clock.current += dt * 0.8
    const put = (name: string, d: string) => paths.current[name]?.setAttribute('d', d)
    for (const control of DEPTH) {
      const moment: Moment = { amount: live ? source.sound.depth[control.key] : 0, time: clock.current, beat: energy(tenths, control.from, control.to) }
      const [body, edge] = PICTURES[control.key](moment)
      put(`${control.key}-body`, body)
      put(`${control.key}-edge`, edge)
    }
    const goal = live ? overDb.peek() : 0
    over.current = glide(over.current, goal, dt, 0.35)
    const [kept, lost] = crest(over.current, source.sound.limit, clock.current)
    put('kept', kept)
    put('lost', lost)
    return Math.abs(goal - over.current) > 0.05
  })
  const ref = (name: string) => (el: SVGPathElement | null) => void (paths.current[name] = el)
  return (
    <section aria-label="Бас и объём" class="depth blocks" inert={!current.value!.on}>
      {DEPTH.map((control) => {
        const value = valueOf(sound, control)
        return (
          <div key={control.key} onPointerEnter={enter(control)} onPointerLeave={leave}>
            <div class="block" style={{ '--share': `${value}%` }}>
              <svg aria-hidden="true" viewBox="0 0 200 90" preserveAspectRatio="none">
                <path ref={ref(`${control.key}-body`)} class="body" />
                <path ref={ref(`${control.key}-edge`)} class="edge" />
              </svg>
              <span class="rail">
                <span />
              </span>
              <DepthGrip control={control} />
            </div>
            <div class="name">
              <label for={control.key}>{control.name}</label>
              <span class={value ? 'set' : ''}>{value}</span>
            </div>
          </div>
        )
      })}
      <div>
        <div class="block plain">
          <svg aria-hidden="true" viewBox="0 0 200 90" preserveAspectRatio="none">
            <path ref={ref('lost')} class="lost" />
            <path ref={ref('kept')} class="body" />
          </svg>
          <Hardness />
        </div>
        <div class="name">
          <label for="limit">Перегруз</label>
          <Over />
        </div>
      </div>
    </section>
  )
}

/** View 2: low sliders, which leave the most room for the graph. */
export function Bars() {
  const { sound } = current.value!
  return (
    <section aria-label="Бас и объём" class="depth bars" inert={!current.value!.on}>
      {DEPTH.map((control) => {
        const value = valueOf(sound, control)
        return (
          <div key={control.key} class="meter" style={{ '--share': `${value}%` }} onPointerEnter={enter(control)} onPointerLeave={leave}>
            <div class="name">
              <label for={control.key}>{control.name}</label>
              <span class={value ? 'set' : ''}>{value}</span>
            </div>
            <span class="rail">
              <span />
            </span>
            <DepthGrip control={control} />
          </div>
        )
      })}
      <Limit />
    </section>
  )
}

/** View 3: each control stands under its own part of the graph. */
export function Columns() {
  const { sound } = current.value!
  return (
    <section aria-label="Бас и объём" class="columns" inert={!current.value!.on}>
      {DEPTH.map((control, i) => {
        const [from, to] = [toX(EDGES[i]!), toX(EDGES[i + 1]!)]
        return (
          <div
            key={control.key}
            class="pillar"
            style={{ left: `${from * 100}%`, width: `calc(${(to - from) * 100}% - 3px)`, '--share': `${valueOf(sound, control)}%` }}
            onPointerEnter={enter(control)}
            onPointerLeave={leave}
          >
            <span class="fill" />
            <div class="name">
              <label for={control.key}>{control.name}</label>
              <span>{valueOf(sound, control)}</span>
            </div>
            <DepthGrip control={control} vertical />
          </div>
        )
      })}
    </section>
  )
}

export const Limit = ({ vertical = false }: { vertical?: boolean }) => (
  <div class="limit" inert={!current.value!.on}>
    <div class="name">
      <label for="limit">Перегруз</label>
      <Over />
    </div>
    <Hardness vertical={vertical} />
  </div>
)
