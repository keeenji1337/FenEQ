// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ours, root, traces } from '../unnamed.mjs'

const look = (text, code = 'utf8') => traces(Buffer.from(text, code), 'C:\\Users\\longname77', 'D:\\Work\\FenEQ')

describe('what goes to people', () => {
  it.each([
    ['as it is', String.raw`panicked at C:\Users\longname77\.cargo\registry\src\lib.rs`],
    ['in other letters', 'LONGNAME77'],
    ['the short way', String.raw`D:\Temp\LONGNA~1\cache`],
    ['of somebody else', 'c:/users/another/file.rs'],
    ['of the project', String.raw`d:\\work\\feneq\\crates\\dsp\\src\\lib.rs`],
  ])('does not tell the folders %s', (_, text) => {
    expect(look(text)).not.toEqual([])
    expect(look(text, 'utf16le')).not.toEqual([])
  })

  it('may tell everything else', () => {
    expect(look(String.raw`home\.cargo\registry\src\lib.rs, feneq\crates\dsp, https://github.com/users, C:\Program Files\FenEQ`)).toEqual([])
    expect(look('')).toEqual([])
  })

  it('may use the name of the user as a word when it is short', () => {
    const short = (text) => traces(Buffer.from(text), 'C:\\Users\\max', 'D:\\Work\\FenEQ')
    expect(short('Math.max(1, 2)')).toEqual([])
    expect(short(String.raw`E:\profiles\max\notes.txt`)).toEqual(['max'])
  })

  it('is not in what git would show either', () => {
    const { status, stdout } = spawnSync('git', ['ls-files', '-coz', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    if (status !== 0) return // The sources without their history.
    const files = stdout.split('\0').filter((file) => file && existsSync(join(root, file)))
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter((file) => ours(readFileSync(join(root, file))).length)).toEqual([])
  })

  it('has a sound core for browsers without them', () => {
    expect(traces(readFileSync(join(root, 'extension/core.wasm')))).toEqual([])
  })
})
