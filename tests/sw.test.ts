import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'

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
})
