// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import type { Row } from './state'

/** Sites people play sound on, by the names they know them. */
const NAMES = new Map(Object.entries({
  'youtube.com': 'YouTube',
  'm.youtube.com': 'YouTube',
  'music.youtube.com': 'YouTube Music',
  'open.spotify.com': 'Spotify',
  'soundcloud.com': 'SoundCloud',
  'music.apple.com': 'Apple Music',
  'music.yandex.ru': 'Яндекс Музыка',
  'music.yandex.com': 'Яндекс Музыка',
  'kinopoisk.ru': 'Кинопоиск',
  'hd.kinopoisk.ru': 'Кинопоиск',
  'vk.com': 'ВКонтакте',
  'vk.ru': 'ВКонтакте',
  'vkvideo.ru': 'VK Видео',
  'rutube.ru': 'RUTUBE',
  'zvuk.com': 'Звук',
  'twitch.tv': 'Twitch',
  'kick.com': 'Kick',
  'discord.com': 'Discord',
  'web.telegram.org': 'Telegram',
  'netflix.com': 'Netflix',
  'deezer.com': 'Deezer',
  'tidal.com': 'TIDAL',
  'listen.tidal.com': 'TIDAL',
  'bandcamp.com': 'Bandcamp',
  'vimeo.com': 'Vimeo',
  'tiktok.com': 'TikTok',
  'instagram.com': 'Instagram',
  'x.com': 'X',
  'reddit.com': 'Reddit',
  'faceit.com': 'FACEIT',
}))
export const siteTitle = (host: string) => NAMES.get(host) ?? host

/** "Chrome" says as much as "Google Chrome". */
export const shortBrowser = (title: string) => title.replace(/^(Google|Microsoft|Mozilla) (?=\S)/, '')

/** The name people call it by. */
export const shortApp = (title: string) => title.replace(/^Telegram Desktop$/, 'Telegram')

/** "(3) Nightcall - YouTube" without what stands next to it anyway. */
export function pageTitle(title: string, site: string) {
  const clean = title.replace(/^\(\d+\+?\)\s*/, '').trim()
  const ending = clean.match(/^(.+?)\s*[-–—|·]\s*([^-–—|·]+)$/)
  return ending && ending[2]!.trim().toLowerCase() === site.toLowerCase() ? ending[1]! : clean
}

const hostOf = (row: Row) => row.site?.slice('site:'.length) ?? ''

/** A tab goes by the name of its site, unless there are several of them there. */
export function nameOf(row: Row, all: readonly Row[]) {
  if (row.site === null) return row.kind === 'browser' ? shortBrowser(row.title) : shortApp(row.title)
  const site = siteTitle(hostOf(row))
  if (row.kind !== 'tab' || !all.some((other) => other.kind === 'tab' && other.site === row.site && other.id !== row.id)) return site
  return pageTitle(row.title, site) || site
}

/** Where to look for it on the computer. */
export function whereOf(row: Row, all: readonly Row[]) {
  if (row.kind === 'tab') {
    const browser = all.find((r) => r.id === row.browser)
    const site = siteTitle(hostOf(row))
    const name = nameOf(row, all)
    // Whichever of the two is not in the name already.
    const other = name === site ? pageTitle(row.title, site) : site
    return `Вкладка в ${browser ? shortBrowser(browser.title) : 'браузере'}${other && other !== name ? `, ${other}` : ''}`
  }
  if (!row.open) return row.source.on ? 'Сейчас не звучит. Обработка включится сама' : 'Сейчас не звучит'
  return row.kind === 'browser' ? 'Браузер, все вкладки сразу' : 'Программа'
}
