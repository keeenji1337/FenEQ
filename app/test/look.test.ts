// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEPTH, EDGES } from '../src/depth'
import { letterColor, mainColor } from '../src/icons'
import { FIRST, VIEWS, readLook } from '../src/look'
import { PICTURES, crest, energy } from '../src/pictures'
import { nameOf, pageTitle, shortBrowser, siteTitle, whereOf } from '../src/sites'
import type { Row } from '../src/state'

afterEach(() => vi.restoreAllMocks())

describe('the look of the window', () => {
  it('is read back as it was saved', () => {
    for (const [view] of VIEWS) expect(readLook(JSON.stringify({ view }))).toEqual({ view })
  })

  it.each([null, '', '{', '7', '[]', 'null', '{"view":9,"themes":5}', '{"view":"2","themes":{"1":"toString"}}', '{"themes":null}'])('is the usual one for %s', (text) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(readLook(text)).toEqual(FIRST)
  })

  it('says so when it could not be saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full') } })
    vi.resetModules()
    const [{ look, setView }, { notice }] = await Promise.all([import('../src/look'), import('../src/state')])
    setView(3)
    vi.unstubAllGlobals()
    expect(look.value.view).toBe(3)
    expect(notice.value).toMatch(/^Вид окна не сохранился/)
  })

  it('stays when there was more to choose from: colours, and points beside the line', () => {
    expect(readLook('{"view":2,"points":"apart","themes":{"1":"graphite","2":"blue","3":"cherry"}}')).toEqual({ view: 2 })
  })
})

describe('names', () => {
  const row = (id: string, more: Partial<Row>): Row => ({ id, title: id, playing: true, open: true, trouble: null, within: null, kind: 'app', site: null, browser: null, source: {} as never, ...more })
  const chrome = row('chrome.exe', { title: 'Google Chrome', kind: 'browser' })
  const tab = (id: string, host: string, title: string) => row(id, { title, kind: 'tab', site: `site:${host}`, browser: 'chrome.exe' })
  const song = tab('1', 'youtube.com', '(3) Kavinsky - Nightcall - YouTube')
  const live = tab('2', 'youtube.com', 'Live - YouTube')
  const other = tab('3', 'example.org', 'Example')

  it('are those people use', () => {
    expect([siteTitle('open.spotify.com'), siteTitle('music.yandex.ru'), siteTitle('127.0.0.1'), siteTitle('constructor')]).toEqual(['Spotify', 'Яндекс Музыка', '127.0.0.1', 'constructor'])
    expect(['Google Chrome', 'Microsoft Edge', 'Yandex', 'Google'].map(shortBrowser)).toEqual(['Chrome', 'Edge', 'Yandex', 'Google'])
  })

  it.each([
    ['(3) Kavinsky - Nightcall - YouTube', 'YouTube', 'Kavinsky - Nightcall'],
    ['Stream lofi beats | SoundCloud', 'SoundCloud', 'Stream lofi beats'],
    ['Spotify – Веб-плеер', 'Spotify', 'Spotify – Веб-плеер'],
    ['YouTube', 'YouTube', 'YouTube'],
    ['(1)', 'YouTube', ''],
    ['', 'YouTube', ''],
    ['Рок-н-ролл', 'YouTube', 'Рок-н-ролл'],
  ])('of the page «%s» come without the site', (title, site, clean) => expect(pageTitle(title, site)).toBe(clean))

  it('tell two tabs of one site apart', () => {
    expect(nameOf(song, [chrome, song, other])).toBe('YouTube')
    expect([song, live, other].map((r) => nameOf(r, [chrome, song, live, other]))).toEqual(['Kavinsky - Nightcall', 'Live', 'example.org'])
  })

  it('come with the place where it sounds', () => {
    const all = [chrome, song, other]
    expect(whereOf(song, all)).toBe('Вкладка в Chrome, Kavinsky - Nightcall')
    expect(whereOf(song, [chrome, song, live])).toBe('Вкладка в Chrome, YouTube')
    expect(whereOf(tab('4', 'youtube.com', 'YouTube'), [chrome])).toBe('Вкладка в Chrome')
    expect(whereOf(song, [song])).toBe('Вкладка в браузере, Kavinsky - Nightcall')
    expect(whereOf(chrome, all)).toBe('Браузер, все вкладки сразу')
    expect(whereOf(row('cs2.exe', {}), all)).toBe('Программа')
    // Nobody knows whether it is closed or only silent.
    const waits = (on: boolean) => whereOf(row('cs2.exe', { open: false, source: { on } as never }), all)
    expect([waits(true), waits(false)]).toEqual(['Сейчас не звучит. Обработка включится сама', 'Сейчас не звучит'])
  })
})

describe('icons kept from the last time', () => {
  const kept = async (text: string | null) => {
    vi.stubGlobal('localStorage', { getItem: () => text, setItem: () => {} })
    vi.resetModules()
    return (await import('../src/icons')).icons.value
  }
  const good = { url: 'data:image/png;base64,AA', tint: 'rgb(1 2 3)' }
  afterEach(() => vi.unstubAllGlobals())

  it('are taken back without the broken ones', async () => {
    expect(await kept(JSON.stringify({ a: good, b: { url: 'https://x/y.png', tint: 'red' }, c: null, d: 5, e: { url: good.url } }))).toEqual({ a: good })
  })
  it.each([null, '', '{', 'null', '[]', '7'])('are none for %s', async (text) => expect(await kept(text)).toEqual({}))

  it('leave room for new ones, the longest unseen first', async () => {
    const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`${i}.exe`, { ...good, url: `${good.url}${i}` }]))
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(many), setItem: () => {} })
    vi.stubGlobal('Image', class { decode = async () => {} })
    vi.stubGlobal('OffscreenCanvas', class { getContext = () => ({ drawImage() {}, getImageData: () => ({ data: [] }) }) })
    vi.resetModules()
    vi.doMock('../src/backend', () => ({ backend: { icon: async (id: string) => (id === '0.exe' ? `${good.url}0` : good.url) } }))
    const { icons, wantIcon } = await import('../src/icons')
    // The first of them is on the screen, so it is not the one to go.
    await wantIcon('0.exe', 1)
    await wantIcon('new.exe', 1)
    expect([Object.keys(icons.value).length, '0.exe' in icons.value, '1.exe' in icons.value, 'new.exe' in icons.value]).toEqual([80, true, false, true])
  })
})

describe('the colour of an icon', () => {
  const icon = (...parts: [number, number, number, number, number][]) => parts.flatMap(([count, ...rgba]) => Array.from({ length: count }, () => rgba).flat())
  const channels = (color: string) => color.match(/\d+/g)!.map(Number) as [number, number, number]

  it('is the one there is most of, not a mixture', () => {
    const [r, g, b] = channels(mainColor(icon([60, 220, 40, 40, 255], [40, 40, 200, 60, 255], [300, 255, 255, 255, 255])))
    expect(r > 200 && g < 60 && b < 60).toBe(true)
  })
  it('is bright enough for a dark window', () => expect(Math.max(...channels(mainColor(icon([100, 60, 0, 10, 255]))))).toBeGreaterThanOrEqual(189))
  it('is grey for black, white, clear and empty pictures', () => {
    const grey = mainColor([])
    for (const picture of [icon([99, 0, 0, 0, 255]), icon([99, 255, 255, 255, 255]), icon([99, 255, 0, 0, 0])]) expect(mainColor(picture)).toBe(grey)
  })
  it('of a letter does not change from day to day', () => {
    expect(letterColor('Discord')).toBe(letterColor('Discord'))
    for (const name of ['', 'Я', '🎵 player']) expect(letterColor(name)).toMatch(/^#/)
  })
})

describe('pictures of the controls', () => {
  it('have a place under the graph each', () => expect(EDGES).toHaveLength(DEPTH.length + 1))
  it('are drawable at both ends, in silence and in noise', () => {
    for (const { key } of DEPTH)
      for (const amount of [0, 1])
        for (const beat of [0, 1])
          for (const path of PICTURES[key]({ amount, time: 1e6, beat })) {
            expect(path).toMatch(/^M/)
            expect(path).not.toMatch(/NaN|Infinity|undefined|e[-+]/)
          }
  })
  it('show where the control stands', () => {
    for (const { key } of DEPTH) expect(PICTURES[key]({ amount: 0, time: 1, beat: 0.5 }), key).not.toEqual(PICTURES[key]({ amount: 1, time: 1, beat: 0.5 }))
  })
  it('show the cut off part only when there is one', () => {
    expect(crest(0, 1, 1)[1]).toBe('')
    expect(crest(12, 1, 1)[1]).toMatch(/^M/)
    expect(crest(500, 0, 1).join('')).not.toMatch(/NaN|Infinity/)
    // The slider is seen in the picture as well, and a sound that fits is the same at both ends of it.
    expect(new Set([0, 0.5, 1].map((hardness) => crest(12, hardness, 1)[0])).size).toBe(3)
    expect(crest(0, 0, 1)).toEqual(crest(0, 1, 1))
  })
  it('move with their own part of the sound', () => {
    const silence = Array<number>(111).fill(-1200)
    expect(energy(silence, 20, 20_000)).toBe(0)
    expect(energy([], 20, 60)).toBe(0)
    const bass = silence.map((v, i) => (i < 15 ? -100 : v))
    expect([energy(bass, 20, 60), energy(bass, 9000, 20_000)]).toEqual([1, 0])
  })
})
