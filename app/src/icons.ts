// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { signal } from '@preact/signals'
import { type Target, backend } from './backend'

export interface Icon {
  url: string
  /** The colour people remember it by. */
  tint: string
}

const KEY = 'icons'
/** Those not seen for the longest time go first when there are more. */
const MANY = 80

/** Pictures of applications and sites. Kept between launches: a closed program cannot be asked for its own. */
export const icons = signal<Record<Target, Icon>>(read())

function read(): Record<Target, Icon> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const good = (v: Partial<Icon> | null) => typeof v?.url === 'string' && v.url.startsWith('data:image/') && typeof v.tint === 'string'
    return Object.fromEntries(Object.entries(saved as Record<Target, Icon>).filter(([, icon]) => good(icon)))
  } catch {
    return {}
  }
}

function put(target: Target, icon: Icon) {
  const { [target]: _, ...others } = icons.value
  icons.value = Object.fromEntries([...Object.entries(others), [target, icon] as const].slice(-MANY))
  try {
    localStorage.setItem(KEY, JSON.stringify(icons.value))
  } catch (error) {
    // They will be asked for again next time.
    console.warn('icons were not kept:', error)
  }
}

/** Which picture of each we have asked for. */
const asked = new Map<Target, number>()
/** How many times it could not be drawn. */
const failures = new Map<Target, number>()
const ENOUGH = 3

/** `number` changes together with the picture. */
export async function wantIcon(target: Target, number: number) {
  if (asked.get(target) === number) return
  asked.set(target, number)
  try {
    const url = await backend.icon(target)
    // An application may not have been looked at yet; it is asked for again when the list changes.
    if (!url) return void asked.delete(target)
    const known = icons.value[target]
    put(target, known?.url === url ? known : { url, tint: await tintOf(url) })
  } catch (error) {
    const times = (failures.get(target) ?? 0) + 1
    failures.set(target, times)
    if (times < ENOUGH) asked.delete(target)
    console.warn(`no icon of ${target}:`, error)
  }
}

const SIDE = 24
async function tintOf(url: string) {
  const picture = new Image()
  picture.src = url
  await picture.decode()
  const canvas = new OffscreenCanvas(SIDE, SIDE)
  const paint = canvas.getContext('2d', { willReadFrequently: true })!
  paint.drawImage(picture, 0, 0, SIDE, SIDE)
  return mainColor(paint.getImageData(0, 0, SIDE, SIDE).data)
}

const GREY = 'rgb(140 150 160)'
/** The brighter a pixel's colour, the more it counts. Black, white and grey do not count at all. */
export function mainColor(rgba: ArrayLike<number>) {
  // Twelve parts of the colour wheel: the average of red and green would be a brown nobody has seen there.
  const parts = Array.from({ length: 12 }, () => [0, 0, 0, 0] as [number, number, number, number])
  for (let i = 0; i < rgba.length; i += 4) {
    const [r, g, b, a] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!, rgba[i + 3]!]
    const [high, low] = [Math.max(r, g, b), Math.min(r, g, b)]
    const weight = ((high - low) / 255) * (a / 255)
    if (weight < 0.12) continue
    const turn = high === r ? ((g - b) / (high - low) + 6) % 6 : high === g ? (b - r) / (high - low) + 2 : (r - g) / (high - low) + 4
    const part = parts[Math.min(11, Math.floor(turn * 2))]!
    ;[r, g, b].forEach((v, k) => (part[k]! += v * weight))
    part[3] += weight
  }
  const best = parts.reduce((a, b) => (b[3] > a[3] ? b : a))
  if (!best[3] || best[3] < rgba.length / 4 / 60) return GREY
  const color = best.slice(0, 3).map((v) => v / best[3])
  // Dark ones would drown in a dark window.
  const lift = Math.max(1, 190 / Math.max(...color))
  return `rgb(${color.map((v) => Math.round(Math.min(255, v * lift))).join(' ')})`
}

const LETTERS = ['#4F86B8', '#5E9B6B', '#B5793C', '#9A6BB0', '#B5605F', '#4E9C9C', '#8C8A45']
/** Until there is a picture, a name always gets the same colour. */
export const letterColor = (name: string) => LETTERS[[...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) % 9973, 7) % LETTERS.length]!
