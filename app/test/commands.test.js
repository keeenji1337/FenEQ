// FenEQ, © 2026 kenji1337. https://github.com/keeenji1337/FenEQ
// SPDX-License-Identifier: Apache-2.0
// The window calls the program by name, and nothing else notices a misspelt one until it is clicked.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

it('asks the program only for what it can do', () => {
  const offered = read('../src-tauri/src/main.rs').match(/generate_handler!\[([^\]]+)\]/)[1].split(',').map((name) => name.trim())
  const asked = [...read('../src/backend.ts').matchAll(/invoke(?:<[^(]*>)?\('(\w+)'/g)].map((found) => found[1])
  expect(asked.length).toBeGreaterThan(5)
  expect(new Set(asked)).toEqual(new Set(offered))
})

it('gives everything the program needs for it, by the right names', () => {
  const program = read('../src-tauri/src/main.rs')
  const told = [...read('../src/backend.ts').matchAll(/invoke(?:<[^(]*>)?\('(\w+)'(?:, \{([^}]*)\})?\)/g)]
  expect(told.length).toBeGreaterThan(5)
  for (const [, command, given = ''] of told) {
    const [, wanted] = program.match(new RegExp(`fn ${command}\\(([^)]*)\\)`))
    // The rest is given by Tauri itself.
    const names = wanted.split(/, (?=\w+: )/).filter((one) => one && !/State<|AppHandle|WebviewWindow/.test(one)).map((one) => one.split(':')[0].trim())
    expect(given.split(',').map((name) => name.trim()).filter(Boolean), command).toEqual(names)
  }
})
