// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Writes THIRD-PARTY.txt: whose work FenEQ is built from, and on what terms. It goes into the installer.
//   npm run licenses   (after any change of dependencies)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const app = import.meta.dirname, root = resolve(app, '..')
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r', '').trim()
const { packages, resolve: tree } = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'], { cwd: root, maxBuffer: 1e9, encoding: 'utf8' }))
const used = new Set(tree.nodes.map((n) => n.id))
const crates = packages.filter((p) => p.source && used.has(p.id)).map((p) => ({ name: p.name, version: p.version, license: p.license ?? 'see its text', home: p.repository ?? `https://crates.io/crates/${p.name}`, folder: dirname(p.manifest_path) }))

/** What gets into the window: the dependencies of the page and everything they need themselves. */
const pages = new Map()
const add = (name) => {
  if (pages.has(name)) return
  const folder = join(app, 'node_modules', name)
  if (!existsSync(folder)) throw new Error(`${name} is not installed: run npm install`)
  const p = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
  pages.set(name, { name, version: p.version, license: p.license, home: p.homepage ?? `https://www.npmjs.com/package/${name}`, folder })
  Object.keys(p.dependencies ?? {}).forEach(add)
}
Object.keys(JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).dependencies).forEach(add)

/** Built in as well, though no list of packages names them. */
const besides = [
  { name: 'Rust standard library', version: '', license: 'MIT OR Apache-2.0', home: 'https://github.com/rust-lang/rust' },
  { name: 'Microsoft WebView2 Loader', version: '', license: 'BSD-3-Clause', home: 'https://aka.ms/webview2' },
]
/** They come without a text. It is either the one of a neighbour, or lies in the folder `licenses`. */
const texts = new Map()
const lent = { 'alloc-stdlib': 'alloc-no-stdlib', selectors: 'cssparser', 'tauri-plugin': 'tauri', 'Rust standard library': 'tauri' }
const kept = { 'webview2-com': 'webview2-com', 'webview2-com-macros': 'webview2-com', 'webview2-com-sys': 'webview2-com', 'Microsoft WebView2 Loader': 'webview2-loader' }

const all = [...crates, ...pages.values(), ...besides].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'))
/** Some keep the terms of what they have borrowed deeper inside. */
const own = ({ folder }) =>
  !folder ? [] : readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|unlicense|copyright)/i.test(f.name) && !/\.(rs|js|mjs|ts|html|json)$/i.test(f.name) && !/node_modules/.test(f.parentPath.slice(folder.length)))
    .map((f) => read(join(f.parentPath, f.name))).filter(Boolean)
for (const one of all) {
  const { name, version } = one
  let found = own(one)
  if (!found.length && kept[name]) found = [read(join(app, `licenses/${kept[name]}.txt`))]
  if (!found.length && lent[name]) found = own(all.find((p) => p.name === lent[name]) ?? {})
  if (!found.length) throw new Error(`${name} ${version} comes without the text of its license (${one.license}): find it, and put it into app/licenses`)
  for (const text of new Set(found)) texts.set(text, [...(texts.get(text) ?? []), `${name} ${version}`.trim()])
}
const line = '='.repeat(80)
writeFileSync(join(root, 'THIRD-PARTY.txt'), `FenEQ is made by kenji1337, https://github.com/keeenji1337/FenEQ
It is built from the work of other people, listed here with their terms.

${all.map((p) => `${`${p.name} ${p.version}`.trim()}: ${p.license}, ${p.home}`).join('\n')}

${[...texts].map(([text, names]) => `${line}\n${names.join(', ')}\n${line}\n\n${text}\n`).join('\n')}`)
console.log(`${all.length} packages, ${texts.size} texts`)
