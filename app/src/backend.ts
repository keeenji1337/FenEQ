// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { Channel, invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Preset, Strip } from './presets'
import type { Sound } from './sound'

/** Name of the executable in lower case: "chrome.exe". */
export type AppId = string
/** "tab:…", "site:youtube.com" or the name of an application. Settings are kept under these. */
export type Target = string

export interface Source {
  on: boolean
  title: string
  preset: string
  changed: boolean
  /** Taken off the list by the user, until it plays or is added again. */
  hidden?: boolean
  sound: Sound
}

/** A program that can be added to the list. */
export interface KnownApp {
  id: AppId
  title: string
}

export interface AudioApp {
  id: AppId
  title: string | null
  playing: boolean
  level: number
  /** Why it is not processed, though it is switched on. */
  trouble: string | null
}

export interface Tab {
  id: Target
  site: Target
  browser: AppId
  title: string
  playing: boolean
  level: number
  trouble: string | null
  /** Grows with every new picture of the site, 0 while there is none. */
  icon: number
}

/** A newer version of the program. */
export interface Newer {
  version: string
  /** Percent of it that is here already, once the user has asked for it. */
  progress: number | null
}

export interface Picture {
  apps: AudioApp[]
  tabs: Tab[]
  /** Browsers whose tabs can be told apart. */
  browsers: AppId[]
  /** The tab on which the user has just clicked our icon. */
  picked: Target | null
  /** Tenths of a decibel below full scale, left to right across the graph. */
  spectrum: number[]
  overDb: number
  notice: string | null
  update: Newer | null
}

/** The program about itself. */
export interface About {
  version: string
  author: string
  /** Starts with Windows. Nothing if Windows does not say. */
  autostart: boolean | null
}

export interface Start {
  settings: { sources: Record<Target, Source>; presets: Preset[]; strip?: Strip }
  failure: string | null
}

export const backend = {
  start: () => invoke<Start>('start'),
  /** Without a source its settings are forgotten. */
  setSource: (target: Target, source: Source | null) => invoke<void>('set_source', { target, source }),
  setPresets: (presets: readonly Preset[], strip: Strip) => invoke<void>('set_presets', { presets, strip }),
  playOriginal: (target: Target | null) => invoke<void>('play_original', { target }),
  show: (target: Target | null) => invoke<void>('show', { target }),
  /** An image as an address, or nothing while there is none. Fails when it cannot be drawn. */
  icon: (target: Target) => invoke<string | null>('icon', { target }),
  connectBrowser: () => invoke<void>('connect_browser'),
  showExtension: () => invoke<void>('show_extension'),
  /** Programs with a window on the screen. */
  programs: () => invoke<KnownApp[]>('programs'),
  /** Asks for the file of a program. Nothing if the user has changed their mind. */
  pickProgram: () => invoke<KnownApp | null>('pick_program'),
  dismissNotice: () => invoke<void>('dismiss_notice'),
  about: () => invoke<About>('about'),
  setAutostart: (on: boolean) => invoke<void>('set_autostart', { on }),
  /** Opens the folder with the settings. */
  showData: () => invoke<void>('show_data'),
  /** Opens the page of the project. */
  showProject: () => invoke<void>('show_project'),
  /** Is there a newer version? The picture tells which one. */
  checkUpdate: () => invoke<boolean>('check_update'),
  /** Downloads it and starts the program anew. Answers only if that did not work out. */
  installUpdate: () => invoke<void>('install_update'),
  /** Ends the program. Every application gets its own sound back. */
  quit: () => invoke<void>('quit'),
  /** The menu by the clock: brings the big window up, goes away, says how large it is. */
  openWindow: () => invoke<void>('open_main'),
  closeTray: () => invoke<void>('close_tray'),
  sizeTray: (width: number, height: number) => invoke<void>('size_tray', { width, height }),
  watch: (onPicture: (picture: Picture) => void) => {
    const pictures = new Channel<Picture>()
    pictures.onmessage = onPicture
    return invoke<void>('watch', { pictures })
  },
}

/** What the title bar of Windows would do. Closed, the window only hides: the sound goes on. */
export const frame = {
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  close: () => getCurrentWindow().close(),
  isMaximized: () => getCurrentWindow().isMaximized(),
}
