// What fkn.app reads from the package: the store art in store/, and the card icon from the web app manifest, whose
// icon paths resolve against the manifest's own place both on the site and inside the package.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, test } from 'vite-plus/test'

// The caps of fkn.app's package listing.
const MAX_BYTES = 1_048_576
const MAX_SIDE = 3_840

const SIZES: Record<string, string> = {
  'store/background.webp': '3840x1240',
  'store/cover.webp': '600x900',
  'store/files.webp': '2880x1800',
  'store/photos.webp': '2880x1800',
  'store/viewer.webp': '2880x1800',
  'store/sharing.webp': '2880x1800',
  'store/phone.webp': '1170x2532',
}

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

/** The size of a still, lossy WebP in its simple form, from its VP8 frame header. */
const webpSize = (path: string) => {
  const bytes = readFileSync(root(path))
  expect(bytes.toString('latin1', 0, 4), path).toBe('RIFF')
  expect(bytes.toString('latin1', 8, 12), path).toBe('WEBP')
  expect(bytes.toString('latin1', 12, 16), `${path} is a still lossy WebP with a plain VP8 chunk`).toBe('VP8 ')
  expect(bytes.readUInt32LE(4) + 8, path).toBe(bytes.length)
  return { bytes: bytes.length, size: `${bytes.readUInt16LE(26) & 0x3fff}x${bytes.readUInt16LE(28) & 0x3fff}` }
}

const pngSize = (path: string) => {
  const bytes = readFileSync(path)
  expect(bytes.subarray(0, 8), path).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  expect(bytes.toString('latin1', 12, 16), path).toBe('IHDR')
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
}

describe('store art', () => {
  test('store/ holds exactly the background, the cover and the five screenshots', () => {
    expect(readdirSync(root('store')).map(name => `store/${name}`).sort()).toEqual(Object.keys(SIZES).sort())
  })

  test.for(Object.entries(SIZES))('%s is a still lossy WebP of %s within the caps', ([path, size]) => {
    const webp = webpSize(path)
    expect(webp.size).toBe(size)
    expect(webp.bytes).toBeLessThanOrEqual(MAX_BYTES)
    for (const side of webp.size.split('x').map(Number)) expect(side).toBeLessThanOrEqual(MAX_SIDE)
  })
})

describe.for(['drive', 'photos'])('public/%s.webmanifest', name => {
  const path = root(`public/${name}.webmanifest`)
  const text = readFileSync(path, 'utf8')
  const icons = (JSON.parse(text) as { icons: Array<{ src: string, sizes: string, type: string, purpose: string }> }).icons

  test('names the PNGs and the SVG, every one for any purpose', () => {
    expect(icons).toEqual([
      { src: `icons/${name}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `icons/${name}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${name}.svg`, sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
    ])
  })

  test('resolves every icon next to the manifest, each PNG at its declared size', () => {
    for (const icon of icons) {
      const file = join(dirname(path), icon.src)
      expect(existsSync(file), icon.src).toBe(true)
      if (icon.type === 'image/png') expect(pngSize(file)).toBe(icon.sizes)
    }
  })

  test('has no em or en dash', () => {
    expect(text).not.toMatch(/[\u2013\u2014]/)
  })
})
