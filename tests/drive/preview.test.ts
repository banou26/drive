import { describe, expect, test } from 'vite-plus/test'

import {
  classifyPreview,
  decodeTextPreview,
  isLikelyTextBytes,
  MAX_TEXT_PREVIEW_BYTES,
  sniffRasterMime,
} from '../../src/drive/preview'

describe('preview safety', () => {
  test('sniffs raster magic bytes and rejects active markup formats', () => {
    expect(sniffRasterMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe('image/png')
    expect(sniffRasterMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffRasterMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('image/gif')
    expect(sniffRasterMime(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull()
    expect(sniffRasterMime(new TextEncoder().encode('<!doctype html><script>alert(1)</script>'))).toBeNull()
  })

  test('classifies HTML and SVG strictly as text or none, never image', () => {
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    expect(classifyPreview({ name: 'vector.svg', mime: 'image/svg+xml', size: svgBytes.length }, svgBytes)).toBe('text')

    const htmlBytes = new TextEncoder().encode('<html><script>window.x=1</script></html>')
    expect(classifyPreview({ name: 'index.html', mime: 'text/html', size: htmlBytes.length }, htmlBytes)).toBe('text')

    // Even a polyglot named photo.png containing HTML is rejected from image if headerBytes do not match raster magic
    expect(classifyPreview({ name: 'photo.png', mime: 'image/png', size: htmlBytes.length }, htmlBytes)).toBe('none')

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(classifyPreview({ name: 'photo.png', mime: 'application/octet-stream', size: 1024 }, pngHeader)).toBe('image')
    expect(classifyPreview({ name: 'huge.png', mime: 'image/png', size: 40 * 1024 * 1024 }, pngHeader)).toBe('none')
    expect(classifyPreview({ name: 'huge-mime.png', mime: 'image/png', size: 40 * 1024 * 1024 })).toBe('none')
  })

  test('allows safe video/audio formats within cap and truncates oversized text', () => {
    expect(classifyPreview({ name: 'clip.mp4', mime: 'video/mp4', size: 5_000_000 })).toBe('video')
    expect(classifyPreview({ name: 'song.mp3', mime: 'audio/mpeg', size: 2_000_000 })).toBe('audio')
    expect(classifyPreview({ name: 'big.mp4', mime: 'video/mp4', size: 100_000_000 })).toBe('none')

    const over = new Uint8Array(MAX_TEXT_PREVIEW_BYTES + 10)
    over.fill(0x61)
    const decoded = decodeTextPreview(over)
    expect(decoded.truncated).toBe(true)
    expect(decoded.text.length).toBe(MAX_TEXT_PREVIEW_BYTES)

    expect(isLikelyTextBytes(new Uint8Array([0x48, 0x69, 0x0a]))).toBe(true)
    expect(isLikelyTextBytes(new Uint8Array([0x00, 0x01, 0x02]))).toBe(false)
  })
})
