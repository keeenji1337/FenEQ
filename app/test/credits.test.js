// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// Whose program this is has to be said everywhere, and it has to have one version.
import { readFileSync, readdirSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../..')
const read = (file) => readFileSync(join(root, file), 'utf8')
const PROJECT = 'https://github.com/keeenji1337/FenEQ'
const SIGNED = new Set(['.rs', '.ts', '.tsx', '.js', '.mjs', '.css', '.html', '.nsh', '.py'])
const inside = (folder, recursive = true) => readdirSync(join(root, folder), { recursive, encoding: 'utf8' }).map((file) => `${folder}/${file.replaceAll('\\', '/')}`)
const files = [...inside('app', false), ...inside('app/src-tauri', false), ...['app/src', 'app/test', 'app/src-tauri/src', 'app/src-tauri/windows', 'crates', 'extension'].flatMap((folder) => inside(folder))].filter((file) => SIGNED.has(extname(file)))

describe('credits', () => {
  it('are at the top of every file with code', () => {
    expect(files.length).toBeGreaterThan(80)
    const signed = (top) => top.includes(`© 2026 kenji1337. ${PROJECT}`) && top.includes('SPDX-License-Identifier: Apache-2.0')
    expect(files.filter((file) => !signed(read(file).slice(0, 300)))).toEqual([])
  })

  it('are in everything that tells about the program', () => {
    for (const file of ['LICENSE', 'NOTICE', 'README.md', 'README.en.md', 'THIRD-PARTY.txt', 'Cargo.toml', 'app/package.json', 'app/src-tauri/tauri.conf.json', 'extension/manifest.json']) {
      expect([file, read(file).includes('kenji1337'), read(file).includes(PROJECT)]).toEqual([file, true, true])
    }
  })

  it('name one version everywhere', () => {
    const version = /^version = "(.+)"$/m.exec(read('Cargo.toml'))[1]
    const said = ['app/package.json', 'app/package-lock.json', 'app/src-tauri/tauri.conf.json', 'extension/manifest.json'].map((file) => JSON.parse(read(file)).version)
    expect(said).toEqual(said.map(() => version))
  })
})
