import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { getAmbientMode, setAmbientMode } from '../../src/ui/viewer/ambient-mode'

const memoryStorage = (): Storage => {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: key => store.get(key) ?? null,
    key: index => [...store.keys()][index] ?? null,
    removeItem: key => {
      store.delete(key)
    },
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ambient mode persistence', () => {
  test('defaults to false when localStorage is unavailable or empty', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(getAmbientMode()).toBe(false)

    vi.stubGlobal('localStorage', memoryStorage())
    expect(getAmbientMode()).toBe(false)
  })

  test('stores and clears the preference across calls', () => {
    const storage = memoryStorage()
    vi.stubGlobal('localStorage', storage)

    setAmbientMode(true)
    expect(storage.getItem('drive:ambient-mode')).toBe('1')
    expect(getAmbientMode()).toBe(true)

    setAmbientMode(false)
    expect(storage.getItem('drive:ambient-mode')).toBeNull()
    expect(getAmbientMode()).toBe(false)
  })

  test('ignores localStorage access errors safely', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    vi.stubGlobal('localStorage', blocked)

    expect(() => setAmbientMode(true)).not.toThrow()
    expect(() => setAmbientMode(false)).not.toThrow()
    expect(getAmbientMode()).toBe(false)
  })
})
