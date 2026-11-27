// A chunk that fails to load reloads the page once to pick up a new deploy; a chunk that is broken must not loop.
import { expect, test } from 'vite-plus/test'

import { mayReload } from '../src/reload-guard'

const memory = () => {
  const items = new Map<string, string>()
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) }
}

test('the first failure reloads, a second within 10 s does not, and one after 10 s does again', () => {
  const kept = memory()
  expect(mayReload(kept, '/files', 1_000_000)).toBe(true)
  expect(mayReload(kept, '/files', 1_000_001)).toBe(false)
  expect(mayReload(kept, '/files', 1_009_999)).toBe(false)
  expect(mayReload(kept, '/files', 1_010_000)).toBe(true)
})

test('each path has its own count', () => {
  const kept = memory()
  expect(mayReload(kept, '/files', 5_000)).toBe(true)
  expect(mayReload(kept, '/photos', 5_001)).toBe(true)
  expect(mayReload(kept, '/files', 5_002)).toBe(false)
})

test('no storage, or storage that throws, never reloads', () => {
  expect(mayReload(undefined, '/', 1)).toBe(false)
  const broken = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {},
  }
  expect(mayReload(broken, '/', 1)).toBe(false)
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error('full')
    },
  }
  expect(mayReload(full, '/', 1)).toBe(false)
})
