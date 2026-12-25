// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { after, manifest } from '../latest.mjs'

const { plugins } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
const [endpoint] = plugins.updater.endpoints

it('says where the installer of this very version lies', () => {
  const { pub_date, ...rest } = manifest(endpoint, '1.2.3', 'signed')
  expect(rest).toEqual({ version: '1.2.3', platforms: { 'windows-x86_64': { signature: 'signed', url: 'https://github.com/keeenji1337/FenEQ/releases/download/v1.2.3/FenEQ-setup.exe' } } })
  expect(Date.now() - Date.parse(pub_date)).toBeLessThan(5000)
  expect(() => manifest('https://example.com/latest.json', '1.2.3', 'signed')).toThrow('no place for the installer')
})

it('knows which version is newer', () => {
  expect([after('1.0.10', '1.0.9'), after('2.0.0', '1.9.9'), after('1.0.0', '1.0.0'), after('1.0.9', '1.0.10')]).toEqual([true, true, false, false])
})
