// A video's date and shape come from its moov, which can sit after gigabytes of mdat: only box headers and moov may be read.
import { describe, expect, test } from 'vite-plus/test'

import { readMovie } from '../../src/media/mp4'
import { be32, be64, box, largeHeader } from './bytes'

const EPOCH_1904 = 2_082_844_800
const TAKEN = Date.UTC(2024, 4, 6, 7, 8, 9)
const zeros = (count: number) => Array(count).fill(0)

const mvhd = (version: 0 | 1) => (version === 0
  ? box('mvhd', [0, 0, 0, 0], be32(TAKEN / 1000 + EPOCH_1904), be32(0), be32(600), be32(600 * 83 + 300), zeros(80))
  : box('mvhd', [1, 0, 0, 0], be64(TAKEN / 1000 + EPOCH_1904), be64(0), be32(90_000), be64(90_000 * 83 + 45_000), zeros(80)))

const IDENTITY = [0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000]
const QUARTER = [0, 0x1_0000, 0, 0xffff_0000, 0, 0, 0, 0, 0x4000_0000]
const THREE_QUARTERS = [0, 0xffff_0000, 0, 0x1_0000, 0, 0, 0, 0, 0x4000_0000]

const tkhd = (version: 0 | 1, matrix: number[], width: number, height: number) => box(
  'tkhd',
  [version, 0, 0, 3],
  version === 0 ? [...be32(0), ...be32(0), ...be32(1), ...be32(0), ...be32(0)] : [...be64(0), ...be64(0), ...be32(1), ...be32(0), ...be64(0)],
  zeros(8), zeros(8),
  matrix.flatMap(be32),
  be32(width * 0x1_0000), be32(height * 0x1_0000),
)

const hdlr = (handler: string) => box('hdlr', zeros(4), zeros(4), Array.from(handler, char => char.charCodeAt(0)), zeros(12), [0])

const trak = (handler: string, header: number[]) => box('trak', header, box('mdia', box('mdhd', zeros(24)), hdlr(handler)))

const moov = (version: 0 | 1, matrix = IDENTITY) =>
  box('moov', mvhd(version), trak('soun', tkhd(version, IDENTITY, 0, 0)), trak('vide', tkhd(version, matrix, 1_920, 1_080)))

const ftyp = box('ftyp', Array.from('isom', char => char.charCodeAt(0)), be32(512))

/** A file of `size` bytes holding `parts` at their offsets, read through a counter. Bytes past the parts read as zero. */
const source = (parts: Array<{ at: number, bytes: number[] }>, size: number) => {
  const asked: Array<[number, number]> = []
  const read = async (offset: number, length: number) => {
    asked.push([offset, length])
    const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)))
    for (const part of parts) {
      for (let index = 0; index < part.bytes.length; index++) {
        const at = part.at + index - offset
        if (at >= 0 && at < out.length) out[at] = part.bytes[index] ?? 0
      }
    }
    return out
  }
  return { read, asked, total: () => asked.reduce((sum, [, length]) => sum + length, 0) }
}

const EXPECTED = { takenAt: TAKEN, durationMs: 83_500, width: 1_920, height: 1_080 }

describe('readMovie', () => {
  test.for([0, 1] as const)('moov first, version %i boxes', async version => {
    const bytes = [...ftyp, ...moov(version)]
    const file = source([{ at: 0, bytes }], bytes.length)
    expect(await readMovie(file.read, bytes.length)).toEqual(EXPECTED)
  })

  test('moov after a 64 bit mdat of 5 GiB reads only the headers and moov', async () => {
    const mdatSize = 5 * 1_073_741_824
    const tail = moov(0)
    const size = ftyp.length + mdatSize + tail.length
    const file = source([
      { at: 0, bytes: ftyp },
      { at: ftyp.length, bytes: largeHeader('mdat', mdatSize) },
      { at: ftyp.length + mdatSize, bytes: tail },
    ], size)
    expect(await readMovie(file.read, size)).toEqual(EXPECTED)
    expect(file.total()).toBeLessThanOrEqual(16 * 3 + tail.length)
    expect(file.asked.every(([offset, length]) => offset + length <= ftyp.length + 16 || offset >= ftyp.length + mdatSize)).toBe(true)
  })

  test('moov after a 32 bit mdat', async () => {
    const mdat = box('mdat', zeros(4_000))
    const bytes = [...ftyp, ...mdat, ...moov(1)]
    const file = source([{ at: 0, bytes }], bytes.length)
    expect(await readMovie(file.read, bytes.length)).toEqual(EXPECTED)
    expect(file.total()).toBeLessThan(bytes.length - 3_000)
  })

  test.for([
    ['a quarter turn', QUARTER],
    ['three quarters', THREE_QUARTERS],
  ] as const)('%s swaps width and height', async ([, matrix]) => {
    const bytes = [...ftyp, ...moov(0, matrix)]
    const movie = await readMovie(source([{ at: 0, bytes }], bytes.length).read, bytes.length)
    expect([movie?.width, movie?.height]).toEqual([1_080, 1_920])
  })

  test('no moov answers null', async () => {
    const bytes = [...ftyp, ...box('mdat', zeros(64))]
    expect(await readMovie(source([{ at: 0, bytes }], bytes.length).read, bytes.length)).toBe(null)
  })

  test('a box claiming more than the file answers null', async () => {
    const bytes = [...ftyp, ...be32(1_000_000), ...Array.from('mdat', char => char.charCodeAt(0))]
    expect(await readMovie(source([{ at: 0, bytes }], bytes.length).read, bytes.length)).toBe(null)
  })

  test('a moov with no video track answers its time and no size', async () => {
    const bytes = [...ftyp, ...box('moov', mvhd(0), trak('soun', tkhd(0, IDENTITY, 0, 0)))]
    expect(await readMovie(source([{ at: 0, bytes }], bytes.length).read, bytes.length))
      .toEqual({ takenAt: TAKEN, durationMs: 83_500, width: 0, height: 0 })
  })

  test('a creation time of zero is no time', async () => {
    const zero = box('mvhd', [0, 0, 0, 0], be32(0), be32(0), be32(1_000), be32(2_000), zeros(80))
    const bytes = [...ftyp, ...box('moov', zero)]
    expect(await readMovie(source([{ at: 0, bytes }], bytes.length).read, bytes.length)).toEqual({ durationMs: 2_000, width: 0, height: 0 })
  })

  test('every truncation answers without throwing', async () => {
    const bytes = [...ftyp, ...moov(1)]
    for (let length = 0; length <= bytes.length; length += 7) {
      const file = source([{ at: 0, bytes: bytes.slice(0, length) }], length)
      await readMovie(file.read, length)
    }
  })
})
