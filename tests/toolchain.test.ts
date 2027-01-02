// Vite+ names the Vite and the Vitest it is made for. A pin that an update leaves behind keeps the old one, or puts a
// second one beside it.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

const read = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, '..', name), 'utf8'))

test('Vite and Vitest are the ones that Vite+ names, and each is installed once', () => {
  const { devDependencies, overrides } = read('package.json')
  const { packages } = read('package-lock.json')
  const { version, dependencies: { vite, vitest } } = packages['node_modules/vite-plus']
  expect(devDependencies).toMatchObject({ 'vite-plus': version, vite, vitest })
  expect(overrides).toMatchObject({ vite, vitest })
  expect(Object.keys(packages).filter(path => /(^|\/)node_modules\/(vite|vitest)$/.test(path))).toEqual(['node_modules/vite', 'node_modules/vitest'])
})

test('Drive and Media Player share one copy of the browser helpers', () => {
  const { packages } = read('package-lock.json')
  const copies = Object.keys(packages).filter(path => path.endsWith('node_modules/@banou/ponyfill'))
  expect(copies).toEqual(['node_modules/@banou/ponyfill'])
})

test('Drive and Media Player share one copy of libav-wasm', () => {
  const { packages } = read('package-lock.json')
  const copies = Object.keys(packages).filter(path => path.endsWith('node_modules/libav-wasm'))
  expect(copies).toEqual(['node_modules/libav-wasm'])
})

test('Drive, FKN and Media Player share one copy of osra', () => {
  const { packages } = read('package-lock.json')
  const copies = Object.keys(packages).filter(path => path.endsWith('node_modules/osra'))
  expect(copies).toEqual(['node_modules/osra'])
})
