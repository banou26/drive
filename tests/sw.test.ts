import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { describe, expect, test, vi } from 'vite-plus/test'

import { HASHED, stamp } from '../scripts/build-sw.mjs'

describe('service worker build stamping and headers', () => {
  const swSource = readFileSync(resolve('src/sw.js'), 'utf8')

  test('enforces attachment, nosniff, and sandbox headers on streamed downloads', () => {
    expect(swSource).toContain("'Content-Type': 'application/octet-stream'")
    expect(swSource).toContain("'Content-Disposition': disposition(entry.name)")
    expect(swSource).toContain("'X-Content-Type-Options': 'nosniff'")
    expect(swSource).toContain("'Content-Security-Policy': \"default-src 'none'; sandbox\"")
    expect(swSource).toContain("'Cache-Control': 'no-store'")
  })

  test('stamps mode, build id, and asset manifest cleanly', () => {
    const stamped = stamp(swSource, {
      mode: 'cache',
      build: '0123456789abcdef',
      manifest: [['/assets/index-abcd1234.js', 'fedcba9876543210']],
    })
    expect(stamped).toContain('const MODE = "cache"')
    expect(stamped).toContain('const BUILD = "0123456789abcdef"')
    expect(stamped).toContain('["/assets/index-abcd1234.js","fedcba9876543210"]')

    expect(HASHED.test('/assets/index-abcd1234.js')).toBe(true)
    expect(HASHED.test('/assets/app-abcd1234.css')).toBe(true)
    expect(HASHED.test('/sw.js')).toBe(false)
    expect(HASHED.test('/index.html')).toBe(false)
  })

  test('copies older cached assets into new build cache on install and expires aborted/idle streams', async () => {
    vi.useFakeTimers()
    try {
      const listeners = new Map<string, (ev: unknown) => void>()
      const cacheStores = new Map<string, Map<string, { body: string }>>([
        ['drive-assets-prev', new Map([['/assets/old-12345678.js', { body: 'cached-js' }]])],
      ])
      const cachesMock = {
        open: async (name: string) => {
          let map = cacheStores.get(name)
          if (!map) {
            map = new Map()
            cacheStores.set(name, map)
          }
          return {
            put: async (k: string, v: { body: string }) => { map!.set(k, v) },
            match: async (k: string) => map!.get(k) ?? null,
          }
        },
        match: async (path: string) => {
          for (const map of cacheStores.values()) {
            const hit = map.get(path)
            if (hit) return { ...hit, clone: () => ({ ...hit }) }
          }
          return null
        },
      }
      const selfMock = {
        location: { href: 'https://drive.fkn.app/sw.js' },
        addEventListener: (name: string, fn: (ev: unknown) => void) => listeners.set(name, fn),
        clients: { claim: async () => {} },
        skipWaiting: () => {},
      }
      const stamped = stamp(swSource, {
        mode: 'cache',
        build: 'nextbuild1234',
        manifest: [['/assets/old-12345678.js', 'hash1']],
      })
      const context = vm.createContext({
        self: selfMock,
        caches: cachesMock,
        fetch: async () => { throw new Error('unexpected network fetch') },
        Response: class MockResponse {
          constructor(public body: unknown, public init?: { status?: number }) {}
        },
        Headers: class MockHeaders {
          constructor(public init: Record<string, string>) {}
          set() {}
        },
        URL,
        TextEncoder,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
      })
      vm.runInContext(stamped, context)

      const waitPromises: Promise<unknown>[] = []
      listeners.get('install')?.({ waitUntil: (p: Promise<unknown>) => waitPromises.push(p) })
      await Promise.all(waitPromises)
      expect(cacheStores.get('drive-assets-nextbuild1234')?.get('/assets/old-12345678.js')).toBeDefined()

      // stream-abort cleans up unstarted stream immediately
      let closedA = false
      listeners.get('message')?.({
        data: { type: 'stream-open', id: 's-abort', name: 'a.bin', size: 10 },
        ports: [{ postMessage: () => {}, close: () => { closedA = true } }],
      })
      listeners.get('message')?.({ data: { type: 'stream-abort', id: 's-abort' } })
      expect(closedA).toBe(true)

      // unstarted stream expires after idle timeout
      let closedB = false
      listeners.get('message')?.({
        data: { type: 'stream-open', id: 's-idle', name: 'b.bin', size: 10 },
        ports: [{ postMessage: () => {}, close: () => { closedB = true } }],
      })
      vi.advanceTimersByTime(31_000)
      expect(closedB).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
