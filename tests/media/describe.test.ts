// What the timeline knows of a file is decided here from its bytes, with the device's zone standing in where the file has none.
import { readFileSync } from 'node:fs'

import { describe as group, expect, test } from 'vite-plus/test'

import { describe } from '../../src/media/describe'
import { asciiTag, be32, box, jpeg, png, tiff } from './bytes'
import { pngSize } from './fake'

const MODIFIED = Date.UTC(2023, 0, 2, 3, 4, 5)
const blob = (bytes: Uint8Array | number[]) => new Blob([Uint8Array.from(bytes)])
const decodes = (width: number, height: number) => async () => ({ width, height })
const never = async () => null
const fixture = (name: string) => readFileSync(new URL(`../e2e/media/${name}`, import.meta.url))

group('describe', () => {
  test('a JPEG with a capture time and offset', async () => {
    const bytes = jpeg(tiff(true, {
      root: [asciiTag(0x010f, 'Canon'), asciiTag(0x0110, 'EOS R5')],
      exif: [asciiTag(0x9003, '2024:05:06 07:08:09'), asciiTag(0x9011, '+02:00')],
    }))
    expect(await describe(blob(bytes), MODIFIED, -300, decodes(3_000, 2_000))).toEqual({
      kind: 'image', takenAt: Date.UTC(2024, 4, 6, 5, 8, 9), zone: 120, width: 3_000, height: 2_000, camera: 'Canon EOS R5',
    })
  })

  test('a capture time without an offset is the wall time on this device', async () => {
    const bytes = jpeg(tiff(false, { root: [], exif: [asciiTag(0x9003, '2024:05:06 07:08:09')] }))
    const media = await describe(blob(bytes), MODIFIED, 540, decodes(10, 20))
    expect(media).toEqual({ kind: 'image', takenAt: Date.UTC(2024, 4, 5, 22, 8, 9), width: 10, height: 20 })
  })

  test('a PNG takes its size from the decoder and its time from the file', async () => {
    expect(await describe(blob(png(640, 480)), MODIFIED, 0, pngSize))
      .toEqual({ kind: 'image', takenAt: MODIFIED, width: 640, height: 480 })
  })

  test('an image the decoder refuses is still an image, of no known size', async () => {
    expect(await describe(blob(jpeg()), MODIFIED, 0, never)).toEqual({ kind: 'image', takenAt: MODIFIED, width: 0, height: 0 })
    expect(await describe(blob(jpeg()), MODIFIED, 0, () => Promise.reject(new Error('no')))).toMatchObject({ width: 0, height: 0 })
  })

  test('an ISO BMFF video reads its moov', async () => {
    const mvhd = box('mvhd', [0, 0, 0, 0], be32(2_082_844_800 + 1_700_000_000), be32(0), be32(1_000), be32(4_250), Array(80).fill(0))
    const bytes = [...box('ftyp', Array.from('mp42', char => char.charCodeAt(0)), be32(0)), ...box('moov', mvhd)]
    expect(await describe(blob(bytes), MODIFIED, 0, never))
      .toEqual({ kind: 'video', takenAt: 1_700_000_000_000, width: 0, height: 0, durationMs: 4_250 })
  })

  test('an ISO BMFF video without a moov falls back to its modified time', async () => {
    const bytes = box('ftyp', Array.from('mp42', char => char.charCodeAt(0)), be32(0))
    expect(await describe(blob(bytes), MODIFIED, 0, never)).toEqual({ kind: 'video', takenAt: MODIFIED, width: 0, height: 0 })
  })

  test('another container is a video of unknown size', async () => {
    expect(await describe(blob([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]), MODIFIED, 0, never))
      .toEqual({ kind: 'video', takenAt: MODIFIED, width: 0, height: 0 })
  })

  test.for([
    ['text', new TextEncoder().encode('hello')],
    ['audio', Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0])],
    ['an empty file', new Uint8Array()],
  ] as const)('%s is not media', async ([, bytes]) => {
    expect(await describe(blob(bytes), MODIFIED, 0, decodes(1, 1))).toBe(null)
  })

  test('a HEIC photo takes its date and camera from its Exif item and its size from its container, with no decoder', async () => {
    const harbour = { kind: 'image', takenAt: Date.UTC(2022, 4, 6, 5, 8, 9), zone: 120, width: 64, height: 48, camera: 'Apple iPhone 15' }
    expect(await describe(blob(fixture('harbour.heic')), MODIFIED, 540, never)).toEqual(harbour)
    expect(await describe(blob(fixture('harbour-turned.heic')), MODIFIED, 540, never)).toEqual({ ...harbour, width: 48, height: 64 })
  })

  test('a HEIC photo with no date is dated by its modified time', async () => {
    const bytes = box('ftyp', Array.from('heic', char => char.charCodeAt(0)), be32(0))
    expect(await describe(blob(bytes), MODIFIED, 0, never)).toEqual({ kind: 'image', takenAt: MODIFIED, width: 0, height: 0 })
  })

  test('a capture time before 1970 is kept, as a scan of an old print carries one', async () => {
    const old = jpeg(tiff(true, { root: [], exif: [asciiTag(0x9003, '1969:12:31 23:00:00')] }))
    expect((await describe(blob(old), MODIFIED, 0, never))?.takenAt).toBe(-3_600_000)
    expect((await describe(blob(png(1, 1)), -5, 0, never))?.takenAt).toBe(-5)
    expect((await describe(blob(png(1, 1)), Number.MAX_SAFE_INTEGER, 0, never))?.takenAt).toBe(0)
  })
})
