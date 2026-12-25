// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import '@fontsource-variable/geologica'
import './style.css'
import { render } from 'preact'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { App } from './App'
import { TrayMenu } from './TrayMenu'
import { hand } from './history'
import { begin } from './state'

const { documentElement: page } = document
// The outline of the chosen button is for those who go by Tab. Escape ends that: whatever has the focus after it must not light up.
window.addEventListener('keydown', (e) => (e.key === 'Tab' || e.key === 'Escape') && page.toggleAttribute('data-tab', e.key === 'Tab'), true)
window.addEventListener('pointerdown', () => (hand(true), page.toggleAttribute('data-tab', false)), true)
for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, () => hand(false), true)
// The button may come up where the page does not see it: over another window, or while Windows moves this one. Whatever is pressed takes the focus from something else, and that is no reason.
window.addEventListener('blur', (e) => e.target === window && hand(false))
window.addEventListener('pointermove', (e) => e.buttons === 0 && hand(false), true)
// The menu of the browser has nothing to do with the window: go back, print, save the page. In a field it can paste.
window.addEventListener('contextmenu', (e) => !(e.target as Element).closest('input[type=text], input:not([type])') && e.preventDefault())
const root = document.getElementById('app')!
// Two windows have this page: the big one, and the menu of the icon by the clock.
if (getCurrentWindow().label === 'tray') render(<TrayMenu />, root)
else {
  render(<App />, root)
  void begin()
}
