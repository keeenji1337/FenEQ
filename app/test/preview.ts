// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Opens the window in an ordinary browser (npm run dev, then /preview.html) with made-up applications.
// ?state=empty|failure|trouble|tabs shows the rarely seen states, ?view=2 another look,
// ?window=tray is the menu by the clock,
// ?short leaves out the application with a name that never fits, ?many adds presets, ?silent takes the sound away.
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import type { AudioApp, KnownApp, Newer, Picture, Start, Tab } from '../src/backend'
import { bassy, clear, deep, night } from './sounds'

const query = new URLSearchParams(location.search)
const state = query.get('state')
const view = query.get('view')
if (view) localStorage.setItem('look', JSON.stringify({ view: Number(view) }))
const apps: AudioApp[] = state === 'empty' ? [] : [
  { id: 'chrome.exe', title: 'Google Chrome', playing: true, level: 0.4, trouble: null },
  { id: 'cs2.exe', title: 'Counter-Strike 2', playing: true, level: 0.2, trouble: null },
  { id: 'discord.exe', title: 'Discord', playing: false, level: 0, trouble: null },
  ...(query.has('short') ? [] : [{ id: 'long.exe', title: 'Приложение с очень длинным названием, которое не помещается даже в самом широком окне', playing: false, level: 0, trouble: null }]),
]
const tab = (id: number, site: string, title: string, more: Partial<Tab> = {}): Tab => ({ id: `tab:a:${id}`, site: `site:${site}`, browser: 'chrome.exe', title, playing: true, level: 0.3, trouble: null, icon: 1, ...more })
const tabs: Tab[] = state !== 'tabs' ? [] : [
  tab(1, 'youtube.com', 'Kavinsky - Nightcall (Official Audio) - YouTube'),
  tab(2, 'soundcloud.com', 'Stream lofi beats | SoundCloud', { playing: false, level: 0 }),
  tab(3, 'open.spotify.com', 'Spotify – Веб-плеер', { trouble: 'Пока без обработки. Открой эту вкладку и нажми значок FenEQ справа от адреса' }),
]
/** Stand-ins for the icons Windows and the browser give. The rest get a letter. */
const picture = (color: string, shape: string, round = 27) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="${round}" fill="${color}"/><path d="${shape}" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>`)}`
const icons: Record<string, string> = {
  'chrome.exe': picture('#2F78D8', 'M50 34a16 16 0 1 1 0 32 16 16 0 0 1 0-32zM50 34h34M36 58L20 32M64 58L48 86', 50),
  'cs2.exe': picture('#C9862B', 'M50 24v18M50 58v18M24 50h18M58 50h18'),
  'discord.exe': picture('#5C68D4', 'M28 26h44v34H54L38 76V60H28z'),
  'site:youtube.com': picture('#D8342B', 'M42 34l24 16-24 16z', 20),
  'site:open.spotify.com': picture('#1FA750', 'M26 40c16-5 34-4 48 4M30 54c13-4 27-3 39 3M34 67c10-3 20-2 30 2', 50),
}
const start: Start = {
  settings: {
    sources: state === 'empty' ? {} : {
      ...(state === 'tabs' && {
        'site:youtube.com': { on: true, title: 'youtube.com', preset: bassy.name, changed: false, sound: bassy.sound },
        'site:open.spotify.com': { on: true, title: 'open.spotify.com', preset: deep.name, changed: false, sound: deep.sound },
      }),
      'chrome.exe': { on: state !== 'tabs', title: 'Google Chrome', preset: deep.name, changed: false, sound: deep.sound },
      'foobar2000.exe': { on: true, title: 'foobar2000', preset: bassy.name, changed: true, sound: bassy.sound },
    },
    presets: [{ name: 'Для наушников', sound: bassy.sound }, ...(query.has('many') ? Array.from({ length: 12 }, (_, i) => ({ name: `Мой звук ${i + 1}`, sound: bassy.sound })) : []), deep, bassy, clear, night],
  },
  failure: state === 'failure' ? 'FenEQ уже запущен' : null,
}

/** What is on the screen of the made-up computer. */
const open: KnownApp[] = [
  { id: 'chrome.exe', title: 'Google Chrome' },
  { id: 'steam.exe', title: 'Steam' },
  { id: 'telegram.exe', title: 'Telegram Desktop' },
  { id: 'vlc.exe', title: 'VLC media player с очень длинным названием' },
]
/** `chosen` is the answer to the question about a file. An error, if it is a text; the same for what is `open`. */
const desk = { large: false, open: open as KnownApp[] | string, chosen: { id: 'aimp.exe', title: 'AIMP' } as KnownApp | string | null, refuses: '', autostart: false as boolean | null, slow: false }

/** What is known about a newer version, and what a look for one comes to. */
const news = { update: null as Newer | null, look: false as boolean | string }

const calls: [string, unknown][] = []
Object.assign(window, { calls, tabs, apps, desk, news })
mockWindows(query.get('window') ?? 'main')
let time = 0
mockIPC((command, args) => {
  if (command === 'start') return start
  if (command === 'icon') return icons[(args as { target: string }).target] ?? null
  if (command === 'programs') return typeof desk.open === 'string' ? Promise.reject(desk.open) : desk.open
  if (desk.refuses && command.endsWith(desk.refuses)) return Promise.reject('нет прав')
  if (command === 'about') return new Promise((done) => setTimeout(() => done({ version: '1.0.0', author: 'kenji1337', autostart: desk.autostart }), desk.slow ? 2000 : 0))
  // Windows may leave it as it was and say nothing.
  if (command === 'set_autostart' && desk.refuses !== 'in silence') desk.autostart = (args as { on: boolean }).on
  if (command === 'pick_program') return typeof desk.chosen === 'string' ? Promise.reject(desk.chosen) : desk.chosen
  if (command === 'check_update') return typeof news.look === 'string' ? Promise.reject(news.look) : news.look
  if (command === 'plugin:window|is_maximized') return desk.large
  if (command === 'plugin:window|toggle_maximize') desk.large = !desk.large
  if (command !== 'watch') return void calls.push([command, structuredClone(args)])
  const { pictures } = args as { pictures: { onmessage: (picture: Picture) => void } }
  if (query.has('silent')) {
    const silent = <T extends { level: number }>(all: T[]) => all.map((one) => ({ ...one, playing: false, level: 0 }))
    return void setInterval(() => pictures.onmessage({ apps: silent(apps), tabs: silent(tabs), browsers: state === 'tabs' ? ['chrome.exe'] : [], picked: null, spectrum: Array(111).fill(-1200), overDb: 0, notice: null, update: news.update }), 33)
  }
  setInterval(() => {
    time += 0.033
    const beat = Math.exp(-((time * 2) % 1) * 5)
    const spectrum = Array.from({ length: 111 }, (_, i) => {
      const octave = (i / 110) * 10.6
      const music = -26 - octave * 4.6 + 9 * beat * Math.exp(-((octave - 2) ** 2)) + 4 * Math.sin(octave * 2.3 + time * 1.7) + 3 * Math.sin(octave * 5.1 - time * 2.9) + 2 * Math.sin(octave * 11.3 + time * 4.1) - (octave < 1 ? 30 * (1 - octave) : 0)
      return Math.round(music * 10)
    })
    const moving = apps.map((a) => ({ ...a, level: a.level * (0.25 + 0.75 * beat) * (1 + 0.8 * Math.sin(time * 1.3 + a.id.length)), trouble: state === 'trouble' && a.id === 'chrome.exe' ? 'Пока без обработки: это приложение не отдаёт звук' : null }))
    pictures.onmessage({ apps: moving, tabs: tabs.map((t) => ({ ...t, level: t.level * (0.25 + 0.75 * beat) * (1 + 0.8 * Math.sin(time * 1.1 + t.id.length + t.site.length)) })), browsers: state === 'tabs' ? ['chrome.exe'] : [], picked: null, spectrum, overDb: 17 * beat, notice: null, update: news.update })
  }, 33)
})
await import('../src/main')
