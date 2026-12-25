// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Rust writes the folders of the computer it runs on into everything it builds. What goes to people is built
// with short names instead, and nothing leaves with the name of whoever has built it.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'

export const root = resolve(import.meta.dirname, '..')
/** Apart from the usual builds: other flags would make both start from nothing every time. */
export const target = join(root, 'target/public')
export const flags = [[homedir(), 'home'], [root, 'feneq']].map(([from, to]) => `--remap-path-prefix=${from}=${to}`)

// Programs keep text one or two bytes a letter.
const lines = (bytes) => bytes.toString('latin1').replaceAll('\0', '').toLowerCase().replaceAll(/[\\/]+/g, '/')

/** The name of the user and the folder of the project, wherever they stand. Windows writes long names as FIRSTS~1 too. */
export function ours(bytes, home = homedir(), project = root) {
  const text = lines(bytes), user = basename(home).toLowerCase()
  const names = [user, `${user.replaceAll(/[^\w-]/g, '').slice(0, 6)}~1`]
  // A user called "max" is a word like any other, unless it is a folder.
  const found = names.filter((name) => text.includes(user.length < 8 && name === user ? `/${name}/` : name))
  return text.includes(project.toLowerCase().replaceAll('\\', '/')) ? [...found, project] : found
}

/** The same, and the folder of any other user as well. */
export const traces = (bytes, home, project) => [...ours(bytes, home, project), ...(/[a-z]:\/users\/[\w.~-]+/.exec(lines(bytes)) ?? [])]

export function unnamed(file) {
  const found = traces(readFileSync(file))
  if (found.length) throw new Error(`${file} tells about this computer: ${found.join(', ')}`)
}
