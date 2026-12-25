// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { computed, signal } from '@preact/signals'
import { useEffect, useMemo, useRef } from 'preact/hooks'
import { Columns, Limit } from './DepthControls'
import { AddPoint, PointBar, tried } from './Points'
import { Steps } from './Steps'
import { DEPTH, EDGES, hovered } from './depth'
import { heightOf, lineAt, placeOf, pull, reshaped, standing, stepsFor } from './line'
import { glide, useFrame, wake } from './living'
import { look } from './look'
import { CURVE_HZ, DB, SAMPLE_RATE, curvePath, decimal, hue, hzText, toDb, toHz, toX, toY } from './scale'
import { shortBrowser } from './sites'
import { type Band, FREQ, GAIN, VOLUME, clamp, isCut, response } from './sound'
import { Power } from './Switch'
import { addBand, current, moveBand, original, owner, point, removeBand, switchOn, updateSound, within } from './state'

const HZ_LABELS: [number, string][] = [[20, '20 Гц'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1 кГц'], [2000, '2'], [5000, '5'], [10_000, '10'], [20_000, '20']]
const strip = (from: number, to: number) => `M${toX(from) * 1000} 0H${toX(to) * 1000}V600H${toX(from) * 1000}Z`
const percent = (v: number) => `${v * 100}%`

/** The settings are heard: switched on, and not being compared with the original. */
export const live = computed(() => !!current.value?.on && !original.value)
const FLAT = CURVE_HZ.map(() => 0)
/** What all of it together does to the sound, dB. */
const total = computed(() => {
  if (!live.value) return { hz: CURVE_HZ, db: FLAT }
  const { sound } = current.value!
  const hz = stepsFor(sound.bands)
  return { hz, db: lineAt(sound, hz) }
})
/** Where a height is on the graph, 0 at the top. The line never leaves the graph. */
const heightAt = (db: number) => clamp(toY(db), 0.01, 0.99)
/** What one point alone does, as a line. */
function hillOf(band: Band) {
  const hz = stepsFor([band])
  return curvePath(response(band, hz, SAMPLE_RATE), hz)
}
const dragging = signal(false)
/** The point under the pointer. */
const near = signal(-1)

export function Graph() {
  const under = look.value.view === 3
  return (
    <section aria-label="Эквалайзер" class="graph" onKeyDown={(e) => e.key === 'Escape' && !(e.target as Element).closest('input, .popup:has(.menu)') && (point.value = -1)}>
      <div class="tools">
        <Steps />
        {live.value && <PointBar />}
        {live.value && <AddPoint />}
      </div>
      <Plot />
      <Volume />
      {under && <Columns />}
      {under && <Limit vertical />}
      {!current.value!.on && <Invitation />}
    </section>
  )
}

/** Everything else is grey and does not answer: this is the one thing to do here. */
const Invitation = () => (
  <div class="untouched">
    <p>{within.value === null ? 'Звук пока без изменений' : `Сейчас меняется звук всего ${shortBrowser(within.value)}`}</p>
    <button type="button" class="primary" onClick={switchOn}>
      {within.value === null ? (
        <>
          <Power />
          Включить
        </>
      ) : (
        'Настраивать вкладки отдельно'
      )}
    </button>
  </div>
)

function Plot() {
  const plot = useRef<HTMLDivElement>(null)
  const { view } = look.value
  const source = current.value!
  const { bands } = source.sound
  const topOf = (index: number) => heightAt(heightOf(bands[index]!))
  const colorOf = (band: Band) => (view === 2 ? hue(placeOf(band)) : undefined)
  const active = live.value ? bands[point.value] : undefined
  // The shaded hill and the numbers above always belong to the same point.
  const lit = active ? point.value : near.value
  // While a shape is being chosen, the graph shows what it would do.
  const hills = active && tried.value ? bands.with(point.value, { ...active, ...reshaped(active, tried.value) }) : bands
  const zone = source.on ? DEPTH.findIndex((d) => d.key === hovered.value) : -1
  const [from, to] = zone === -1 ? [0, 0] : view === 3 ? [EDGES[zone]!, EDGES[zone + 1]!] : [DEPTH[zone]!.from, DEPTH[zone]!.to]

  const at = (x: number, y: number) => {
    const box = plot.current!.getBoundingClientRect()
    return { freq: clamp(toHz((x - box.left) / box.width), FREQ.min, FREQ.max), db: toDb((y - box.top) / box.height) }
  }
  const stop = useRef(() => {})
  const drag = (index: number) => (e: PointerEvent) => {
    if (e.button !== 0) return
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    stop.current()
    point.value = index
    dragging.value = true
    // Taken by its edge, the point must not jump to the pointer.
    const box = handle.getBoundingClientRect()
    const [dx, dy] = [e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2]
    const whose = owner.value
    const move = (ev: PointerEvent) => {
      // Another application may come up under the hand, or the point may be deleted. What has this number then is not the one being dragged.
      if (owner.value !== whose || point.value !== index) return stop.current()
      const { freq, db } = at(ev.clientX - dx, ev.clientY - dy)
      moveBand(index, (b) => pull(b, freq, db))
    }
    // The button itself may be gone before it is released.
    stop.current = () => {
      dragging.value = false
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop.current)
      window.removeEventListener('pointercancel', stop.current)
      stop.current = () => {}
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop.current)
    window.addEventListener('pointercancel', stop.current)
  }
  const press = (index: number) => (e: KeyboardEvent) => {
    const step: Record<string, (b: Band) => Partial<Band>> = {
      ArrowLeft: (b) => standing(b, { at: placeOf(b) / 1.03 }),
      ArrowRight: (b) => standing(b, { at: placeOf(b) * 1.03 }),
      ArrowUp: (b) => standing(b, { gainDb: b.gainDb + 0.5 }),
      ArrowDown: (b) => standing(b, { gainDb: b.gainDb - 0.5 }),
    }
    if (step[e.key]) {
      e.preventDefault()
      point.value = index
      moveBand(index, step[e.key]!)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      point.value = index
    } else if (e.key === 'Delete') removeBand(index)
  }

  useEffect(() => {
    // The page would scroll otherwise, and only a listener added by hand may prevent that.
    const wheel = (e: WheelEvent) => {
      const handle = (e.target as Element).closest<HTMLElement>('[data-band]')
      if (!handle) return
      e.preventDefault()
      moveBand(Number(handle.dataset.band), (b) => ({ q: b.q * 1.1 ** (e.deltaY < 0 ? 1 : -1) }))
    }
    const el = plot.current!
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      stop.current()
    }
  }, [])

  return (
    <div
      class={`plot ${dragging.value ? 'dragging' : ''}`}
      inert={!source.on}
      ref={plot}
      onPointerDown={(e) => !(e.target as Element).closest('button') && (point.value = -1)}
      onDblClick={(e) => {
        if (!live.value || (e.target as Element).closest('button')) return
        const { freq, db } = at(e.clientX, e.clientY)
        addBand(freq, clamp(db, GAIN.min, GAIN.max))
      }}
    >
      <Hills />
      <svg role="img" aria-label="Кривая эквалайзера" viewBox="0 0 1000 600" preserveAspectRatio="none">
        {zone !== -1 && <path d={strip(from, to)} class="zone" />}
        {live.value && hills.map((band, i) => <Hill key={i} id={i} band={band} color={colorOf(band)} shaded={i === lit} bright={i === lit || i === near.value} />)}
      </svg>
      <Line />
      {[24, 12, 0, -12, -24].map((g) => (
        <span class={`db ${g ? '' : 'zero'}`} key={g} style={{ top: percent(toY(g)) }}>
          <span>{g ? decimal(g, 0) : '0 дБ'}</span>
        </span>
      ))}
      {HZ_LABELS.map(([f, text]) => (
        <span class="hz" key={f} style={{ left: percent(toX(f)) }}>
          {text}
        </span>
      ))}
      {live.value && bands.length > 0 && zone === -1 && <span class="sum">Всё вместе</span>}
      {zone !== -1 && (
        <p class="tip about" style={{ left: percent(clamp(toX(Math.sqrt(from * to)), 0.14, 0.93)) }}>
          {DEPTH[zone]!.hint}
        </p>
      )}
      {live.value &&
        bands.map((band, i) => (
          <button
            key={i}
            type="button"
            class={`point ${i === point.value ? 'active' : ''}`}
            data-band={i}
            aria-label={label(band)}
            style={{ left: percent(toX(placeOf(band))), top: percent(topOf(i)), '--c': colorOf(band) }}
            onPointerDown={drag(i)}
            onPointerEnter={() => (near.value = i)}
            onPointerLeave={() => (near.value = -1)}
            onKeyDown={press(i)}
          >
            <span />
          </button>
        ))}
      {active && dragging.value && <Tip band={active} y={topOf(point.value)} />}
      {live.value && !bands.length && <p class="hint">Двойной клик по графику ставит точку</p>}
    </div>
  )
}

interface HillProps {
  id: number
  band: Band
  color: string | undefined
  shaded: boolean
  bright: boolean
}

/** What one point alone does. The slopes melt away before the zero, where those of all the points would lie on one another. */
function Hill({ id, band, color, shaded, bright }: HillProps) {
  // There may be 32 of them, and only one changes at a time.
  const line = useMemo(() => hillOf(band), [band])
  // A cut goes down without an end, and is seen from where it stands. A gradient of no height at all would be a solid colour.
  const reach = (isCut(band.kind) ? 3 : Math.max(Math.abs(band.gainDb), 0.1)) / (2 * DB)
  /** Opacity by the height: 1 is the top, 0 is the zero. The same up and down. */
  const melting = (name: string, steps: [number, number][]) => (
    <linearGradient id={`${name}-${id}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={600 * (0.5 - reach)} y2={600 * (0.5 + reach)}>
      {[...steps.map(([height, opacity]) => [(1 - height) / 2, opacity]), ...steps.toReversed().map(([height, opacity]) => [(1 + height) / 2, opacity])].map(([at, opacity], i) => (
        <stop key={i} offset={at} stop-opacity={opacity} />
      ))}
    </linearGradient>
  )
  return (
    <g class="hill" style={{ '--c': color }}>
      {melting('edge', bright ? [[1, 1], [0.45, 0.9], [0.05, 0]] : [[1, 0.75], [0.75, 0.5], [0.3, 0]])}
      {melting('body', shaded ? [[1, 0.34], [0, 0.06]] : [[1, 0.16], [0.1, 0]])}
      <path d={`${line}L1000 300L0 300Z`} class={shaded ? 'part' : 'rest'} fill={`url(#body-${id})`} />
      <path d={line} class={`slope ${bright ? 'bright' : ''}`} stroke={`url(#edge-${id})`} />
    </g>
  )
}

const shareOf = (volumeDb: number) => (volumeDb - VOLUME.min) / (VOLUME.max - VOLUME.min)

function Volume() {
  const { on, sound } = current.value!
  const { volumeDb } = sound
  return (
    <div class="volume" inert={!on}>
      <label for="volume">Громкость</label>
      {/* If the owner changes while the slider is held, the hand must be left with nothing. */}
      <input
        key={owner.value}
        id="volume"
        class="slider"
        type="range"
        min={VOLUME.min}
        max={VOLUME.max}
        step="0.5"
        value={volumeDb}
        style={{ '--share': percent(shareOf(volumeDb)) }}
        onInput={(e) => updateSound(((volumeDb) => () => ({ volumeDb }))(e.currentTarget.valueAsNumber))}
      />
      <div>{decimal(volumeDb, Number.isInteger(volumeDb) ? 0 : 1)} дБ</div>
    </div>
  )
}

const label = (band: Band) => hzText(placeOf(band)) + (isCut(band.kind) ? '' : `, ${decimal(band.gainDb, 1)} дБ`)

function Tip({ band, y }: { band: Band; y: number }) {
  const x = toX(placeOf(band))
  const above = y > 0.14 && x > 0.08 && x < 0.92
  const place = above ? 'translate(-50%, calc(-100% - 16px))' : x > 0.8 ? 'translate(calc(-100% - 18px), -50%)' : 'translate(18px, -50%)'
  return (
    <div class="tip" style={{ left: percent(x), top: percent(y), transform: place }}>
      {label(band)}
    </div>
  )
}

/** How much of the height each hill takes, and which colour of style.css it gets. */
const LAYERS: [string, number][] = [['--s1', 1], ['--s2', 0.76], ['--s3', 0.54], ['--s4', 0.32]]

/** Where the hills begin to fade, from the top. */
const FADE = 0.62
function fading(paint: CanvasRenderingContext2D, h: number) {
  const fade = paint.createLinearGradient(0, h * FADE, 0, h)
  fade.addColorStop(0, 'transparent')
  fade.addColorStop(1, '#000')
  return fade
}

/** Hills of sound. They go on under the volume and sink there, so that nothing cuts them off. */
function Hills() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const colors = useRef<string[]>([])
  const size = useRef({ width: 0, height: 0, graph: 0 })
  const fade = useRef<CanvasGradient | null>(null)
  useEffect(() => {
    const style = getComputedStyle(canvas.current!)
    colors.current = LAYERS.map(([name]) => style.getPropertyValue(name))
    wake()
  }, [])
  useEffect(() => {
    const el = canvas.current!
    const seen = new ResizeObserver(() => {
      size.current = { width: Math.round(el.offsetWidth * devicePixelRatio), height: Math.round(el.offsetHeight * devicePixelRatio), graph: el.parentElement!.offsetWidth * devicePixelRatio }
      wake()
    })
    // Also when the window moves to a screen with another scale.
    seen.observe(el, { box: 'device-pixel-content-box' })
    return () => seen.disconnect()
  }, [])
  useFrame(({ hills }) => {
    const el = canvas.current
    if (!el) return
    const paint = el.getContext('2d')!
    const { width: w, height: h, graph } = size.current
    if (el.width !== w || el.height !== h) {
      ;[el.width, el.height] = [w, h]
      fade.current = null
    }
    paint.clearRect(0, 0, w, h)
    hills.forEach((values, k) => {
      const last = values.length - 1
      const [name, share] = [colors.current[k]!, LAYERS[k]![1]]
      const top = (i: number): [number, number] => [(i / last) * graph, h - values[i]! * share * h]
      paint.beginPath()
      paint.moveTo(0, h)
      paint.lineTo(...top(0))
      for (let i = 1; i <= last; i++) {
        const [[x0, y0], [x1, y1]] = [top(i - 1), top(i)]
        paint.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2)
      }
      const [x, y] = top(last)
      paint.lineTo(x, y)
      paint.bezierCurveTo(x + (w - x) * 0.4, y, x + (w - x) * 0.5, h, w, h)
      paint.fillStyle = name
      paint.fill()
    })
    // The feet fade out. A mask of the page would do the same at a much higher price.
    paint.globalCompositeOperation = 'destination-out'
    paint.fillStyle = fade.current ??= fading(paint, h)
    paint.fillRect(0, h * FADE, w, h)
    paint.globalCompositeOperation = 'source-over'
  })
  return <canvas ref={canvas} aria-hidden="true" />
}

/** How clear the line is by how much the sound is changed, dB up or down. */
const CLEAR: [number, number][] = [[DB, 1], [6, 0.9], [1.5, 0.16], [0, 0.1]]

/** What all the points do together. Where that is nothing, it melts, as the hills do. */
function Line() {
  const svg = useRef<SVGSVGElement>(null)
  const path = useRef<SVGPathElement>(null)
  const shown = useRef<readonly number[]>(total.peek().db)
  const drawn = useRef('')
  const size = useRef<{ width: number; height: number } | null>(null)
  useEffect(() => {
    const seen = new ResizeObserver(([entry]) => {
      size.current = entry!.contentRect
      wake()
    })
    seen.observe(svg.current!)
    return () => seen.disconnect()
  }, [])
  useFrame(({ dt, calm }) => {
    if (!size.current || !path.current) return
    const { width, height } = size.current
    // The point is under the hand already, and the line must not lag behind it.
    const jump = dragging.value || calm
    const { hz, db: goal } = total.value
    shown.current = jump ? goal : shown.current.map((v, i) => glide(v, goal[i]!, dt, 0.075))
    const moving = shown.current.some((v, i) => Math.abs(v - goal[i]!) > 0.02)
    if (!moving) shown.current = goal
    const next = `M${shown.current.map((db, i) => `${(toX(hz[i]!) * width).toFixed(1)} ${(heightAt(db) * height).toFixed(1)}`).join('L')}`
    // The browser would paint the same line again and again.
    if (next !== drawn.current) path.current.setAttribute('d', (drawn.current = next))
    return moving
  })
  return (
    <svg ref={svg} aria-hidden="true" class={`line-of-sound ${live.value ? '' : 'off'}`}>
      <linearGradient id="total" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100%">
        {[...CLEAR, ...CLEAR.toReversed().map(([db, opacity]) => [-db, opacity] as const)].map(([db, opacity], i) => (
          <stop key={i} offset={toY(db)} stop-opacity={opacity} />
        ))}
      </linearGradient>
      <path ref={path} stroke="url(#total)" />
    </svg>
  )
}

// Keeps the two descriptions of the vertical scale from drifting apart.
if (import.meta.env.DEV) console.assert(DB > GAIN.max, 'points must fit into the graph')
