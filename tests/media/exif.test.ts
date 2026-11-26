// A photo's day and place come from these few tags, and a file is any bytes at all: reading must answer what it can and never throw.
import type { Tag } from './bytes'

import { describe, expect, test } from 'vite-plus/test'

import { readExif } from '../../src/media/exif'
import { asciiTag, jpeg, rationalTag, shortTag, tiff } from './bytes'

const full = (little: boolean) => tiff(little, {
  root: [asciiTag(0x010f, 'FUJIFILM'), asciiTag(0x0110, 'X100V'), shortTag(0x0112, 6, little)],
  exif: [asciiTag(0x9003, '2024:05:06 07:08:09'), asciiTag(0x9011, '+09:00')],
  gps: [
    asciiTag(1, 'N'), rationalTag(2, [[35, 1], [39, 1], [2_190, 100]], little),
    asciiTag(3, 'W'), rationalTag(4, [[139, 1], [41, 1], [3_000, 100]], little),
  ],
})

const EXPECTED = {
  takenAt: Date.UTC(2024, 4, 5, 22, 8, 9),
  zone: 540,
  orientation: 6,
  camera: 'FUJIFILM X100V',
  place: [35 + 39 / 60 + 21.9 / 3600, -(139 + 41 / 60 + 30 / 3600)],
}

describe('readExif', () => {
  test.for([['little endian', true], ['big endian', false]] as const)('every tag, %s', ([, little]) => {
    const exif = readExif(jpeg(full(little)))
    expect({ ...exif, place: exif.place?.map(value => Number(value.toFixed(9))) })
      .toEqual({ ...EXPECTED, place: EXPECTED.place.map(value => Number(value.toFixed(9))) })
  })

  test('without an offset the wall time reads as UTC and there is no zone', () => {
    const bytes = jpeg(tiff(true, { root: [], exif: [asciiTag(0x9003, '2024:05:06 07:08:09')] }))
    expect(readExif(bytes)).toEqual({ takenAt: Date.UTC(2024, 4, 6, 7, 8, 9) })
  })

  test('a negative offset', () => {
    const bytes = jpeg(tiff(false, { root: [], exif: [asciiTag(0x9003, '2024:05:06 07:08:09'), asciiTag(0x9011, '-05:30')] }))
    expect(readExif(bytes)).toEqual({ takenAt: Date.UTC(2024, 4, 6, 12, 38, 9), zone: -330 })
  })

  test.for([
    ['a model that starts with the make', 'Apple', 'Apple iPhone 15', 'Apple iPhone 15'],
    ['the same in another case', 'NIKON CORPORATION', 'nikon corporation Z 6', 'nikon corporation Z 6'],
    ['a make alone', 'Canon', '', 'Canon'],
    ['a model alone', '', 'X100V', 'X100V'],
    ['spaces around both', '  Sony ', ' ILCE-7M4  ', 'Sony ILCE-7M4'],
  ] as const)('camera: %s', ([, make, model, expected]) => {
    const root: Tag[] = [...(make ? [asciiTag(0x010f, make)] : []), ...(model ? [asciiTag(0x0110, model)] : [])]
    expect(readExif(jpeg(tiff(true, { root }))).camera).toBe(expected)
  })

  test('a camera longer than 100 characters is cut', () => {
    expect(readExif(jpeg(tiff(true, { root: [asciiTag(0x0110, 'm'.repeat(150))] }))).camera).toBe('m'.repeat(100))
  })

  test('a file with no EXIF answers nothing', () => {
    expect(readExif(jpeg())).toEqual({})
  })

  test.for([
    ['not a JPEG', Uint8Array.from([0x89, 0x50, 0x4e, 0x47])],
    ['empty', new Uint8Array()],
    ['a lone marker', Uint8Array.from([0xff, 0xd8, 0xff])],
    ['a segment of length 0', Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0, 0])],
    ['garbage after the start', Uint8Array.from([0xff, 0xd8, 1, 2, 3, 4, 5, 6])],
  ] as const)('malformed: %s answers nothing', ([, bytes]) => {
    expect(readExif(bytes)).toEqual({})
  })

  test('every truncation of a full segment answers without throwing, and never more than the whole', () => {
    for (const little of [true, false]) {
      const bytes = jpeg(full(little))
      for (let length = 0; length <= bytes.length; length++) {
        const exif = readExif(bytes.subarray(0, length))
        for (const key of Object.keys(exif)) expect(Object.keys(EXPECTED)).toContain(key)
      }
      expect(readExif(bytes.subarray(0, bytes.length - 40)).camera).toBe('FUJIFILM X100V')
    }
  })

  test('offsets that point outside the segment, a huge count, a zero denominator and a bad date', () => {
    const little = true
    const block = tiff(little, {
      root: [{ tag: 0x010f, type: 2, count: 0x7fff_ffff, data: [1, 2, 3, 4, 5] }, shortTag(0x0112, 9, little)],
      exif: [asciiTag(0x9003, '2024:13:06 07:08:09'), asciiTag(0x9011, '+09:00')],
      gps: [asciiTag(1, 'N'), rationalTag(2, [[35, 0], [1, 1], [1, 1]], little), asciiTag(3, 'E'), rationalTag(4, [[1, 1], [1, 1], [1, 1]], little)],
    })
    expect(readExif(jpeg(block))).toEqual({})
  })

  test('an IFD pointer far past the end', () => {
    const block = tiff(true, { root: [] })
    block[4] = 0xff
    block[5] = 0xff
    block[6] = 0xff
    block[7] = 0x7f
    expect(readExif(jpeg(block))).toEqual({})
  })

  test('only the first 128 KiB are read', () => {
    const padding = Uint8Array.from([0xff, 0xe0, 0xff, 0xff, ...Array(65_533).fill(0)])
    const one = [...padding, ...padding]
    const exif = jpeg(full(true)).subarray(2)
    const bytes = Uint8Array.from([0xff, 0xd8, ...one, ...exif])
    expect(readExif(bytes)).toEqual({})
    expect(readExif(Uint8Array.from([0xff, 0xd8, ...padding, ...exif])).zone).toBe(540)
  })
})
