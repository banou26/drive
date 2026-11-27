// A HEIC photo's date and size come from its meta box alone, and Chrome and Firefox need libheif to show its picture.
import type { Libheif } from '../../src/media/heif'

import { readFileSync } from 'node:fs'

import { describe, expect, test } from 'vite-plus/test'

import { createIdleCache, decodeRgba, readHeifExif, readHeifSize } from '../../src/media/heif'
import { asciiTag, be32, box, tiff } from './bytes'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../e2e/media/${name}`, import.meta.url)))
const HARBOUR = fixture('harbour.heic')
const TURNED = fixture('harbour-turned.heic')

const BUNDLE = 'libheif-js/libheif-wasm/libheif-bundle.mjs'
const libheif = async () => ((await import(BUNDLE)) as { default: () => Libheif }).default()

const fourcc = (text: string) => Array.from(text, char => char.charCodeAt(0))
const be16 = (value: number) => [value >> 8, value & 0xff]
const full = (version: number, flags = 0) => [version, 0, 0, flags]

const TAKEN = Date.UTC(2022, 4, 6, 5, 8, 9)
const EXIF = [...be32(6), ...fourcc('Exif'), 0, 0, ...tiff(false, {
  root: [asciiTag(0x010f, 'Apple'), asciiTag(0x0110, 'iPhone 15')],
  exif: [asciiTag(0x9003, '2022:05:06 07:08:09'), asciiTag(0x9011, '+02:00')],
})]
const IMAGE_BYTES = 40_000

type Options = { iloc?: 0 | 1 | 2, exif?: boolean, irot?: number, wideIpma?: boolean }

const infe = (id: number, type: string) => box('infe', full(2), be16(id), be16(0), fourcc(type), [0])

/** An iloc of the image item then the Exif item, each one extent; version 1 adds a base offset of 4 and 4 byte extent indices. */
const iloc = (version: 0 | 1 | 2, items: Array<[id: number, offset: number, length: number]>) => {
  const id = (value: number) => (version === 2 ? be32(value) : be16(value))
  const entries = items.flatMap(([item, offset, length]) => version === 0
    ? [...id(item), ...be16(0), ...be16(1), ...be32(offset), ...be32(length)]
    : version === 1
      ? [...id(item), ...be16(0), ...be16(0), ...be32(4), ...be16(1), ...be32(0), ...be32(offset - 4), ...be32(length)]
      : [...id(item), ...be16(0), ...be16(0), ...be16(1), ...be32(offset), ...be32(length)])
  const sizes = version === 1 ? [0x44, 0x44] : [0x44, 0x00]
  return box('iloc', full(version), sizes, version === 2 ? be32(items.length) : be16(items.length), entries)
}

const metaBox = (options: Options, exifAt: number, imageAt: number) => {
  const items = options.exif === false ? [infe(1, 'hvc1')] : [infe(1, 'hvc1'), infe(2, 'Exif')]
  const located: Array<[number, number, number]> = [[1, imageAt, IMAGE_BYTES], ...(options.exif === false ? [] : [[2, exifAt, EXIF.length] as [number, number, number]])]
  const properties = [box('ispe', full(0), be32(64), be32(48)), ...(options.irot === undefined ? [] : [box('irot', [options.irot])])]
  const indices = properties.map((_, index) => index + 1)
  const ipma = options.wideIpma
    ? box('ipma', full(0, 1), be32(1), be16(1), [indices.length], indices.flatMap(index => be16(0x8000 | index)))
    : box('ipma', full(0), be32(1), be16(1), [indices.length], indices.map(index => 0x80 | index))
  return box(
    'meta', full(0),
    box('hdlr', full(0), be32(0), fourcc('pict'), Array(13).fill(0)),
    box('pitm', full(0), be16(1)),
    box('iinf', full(0), be16(items.length), ...items),
    iloc(options.iloc ?? 0, located),
    box('iprp', box('ipco', ...properties), ipma),
  )
}

/** ftyp, meta, then an mdat holding the Exif item before 40 kB of image data. */
const heif = (options: Options = {}) => {
  const ftyp = box('ftyp', fourcc('heic'), be32(0), fourcc('mif1'), fourcc('heic'))
  const metaSize = metaBox(options, 0, 0).length
  const exifAt = ftyp.length + metaSize + 8
  const imageAt = exifAt + EXIF.length
  const bytes = Uint8Array.from([...ftyp, ...metaBox(options, exifAt, imageAt), ...box('mdat', EXIF, Array(IMAGE_BYTES).fill(9))])
  return { bytes, imageAt }
}

const source = (bytes: Uint8Array) => {
  const asked: Array<[number, number]> = []
  const read = async (offset: number, length: number) => {
    asked.push([offset, length])
    return bytes.slice(offset, offset + length)
  }
  return { read, asked }
}

const EXPECTED = { takenAt: TAKEN, zone: 120, camera: 'Apple iPhone 15' }

describe('readHeifExif', () => {
  test.for([0, 1, 2] as const)('iloc version %i', async version => {
    const { bytes } = heif({ iloc: version })
    expect(await readHeifExif(source(bytes).read, bytes.length)).toEqual(EXPECTED)
  })

  test('reads the box headers, meta and the Exif item, never the image data', async () => {
    const { bytes, imageAt } = heif()
    const file = source(bytes)
    await readHeifExif(file.read, bytes.length)
    expect(file.asked.every(([offset, length]) => offset + length <= imageAt)).toBe(true)
    expect(file.asked.reduce((sum, [, length]) => sum + length, 0)).toBeLessThan(imageAt)
  })

  test('no Exif item answers nothing', async () => {
    const { bytes } = heif({ exif: false })
    expect(await readHeifExif(source(bytes).read, bytes.length)).toEqual({})
  })

  test('a meta box claiming more than the file answers nothing', async () => {
    const { bytes } = heif()
    const lying = bytes.slice()
    new DataView(lying.buffer).setUint32(24, 1_000_000)
    expect(String.fromCharCode(...lying.subarray(28, 32))).toBe('meta')
    expect(await readHeifExif(source(lying).read, lying.length)).toEqual({})
  })

  test('every truncation answers without throwing', async () => {
    const { bytes } = heif({ iloc: 1 })
    for (let length = 0; length <= bytes.length; length += 13) {
      const cut = bytes.slice(0, length)
      await expect(readHeifExif(source(cut).read, length)).resolves.toBeTypeOf('object')
    }
  })

  test('a read that fails answers nothing', async () => {
    expect(await readHeifExif(() => Promise.reject(new Error('gone')), 100)).toEqual({})
  })

  test('the real fixtures', async () => {
    expect(await readHeifExif(source(HARBOUR).read, HARBOUR.length)).toEqual({ ...EXPECTED, orientation: 1 })
    expect(await readHeifExif(source(TURNED).read, TURNED.length)).toEqual({ ...EXPECTED, orientation: 6 })
  })
})

describe('readHeifSize', () => {
  test.for([
    ['no irot', undefined, false, [64, 48]],
    ['irot 0', 0, false, [64, 48]],
    ['irot 1, a quarter turn', 1, false, [48, 64]],
    ['irot 2, a half turn', 2, false, [64, 48]],
    ['irot 3, with 16 bit ipma indices', 3, true, [48, 64]],
  ] as const)('%s', async ([, irot, wideIpma, [width, height]]) => {
    const { bytes, imageAt } = heif({ irot, wideIpma })
    const file = source(bytes)
    expect(await readHeifSize(file.read, bytes.length)).toEqual({ width, height })
    expect(file.asked.every(([offset, length]) => offset + length <= imageAt)).toBe(true)
  })

  test('the real fixtures, the turned one by its container', async () => {
    expect(await readHeifSize(source(HARBOUR).read, HARBOUR.length)).toEqual({ width: 64, height: 48 })
    expect(await readHeifSize(source(TURNED).read, TURNED.length)).toEqual({ width: 48, height: 64 })
  })

  test('no meta answers null', async () => {
    const bytes = Uint8Array.from(box('ftyp', fourcc('heic'), be32(0)))
    expect(await readHeifSize(source(bytes).read, bytes.length)).toBe(null)
  })
})

const near = (data: Uint8ClampedArray, width: number, x: number, y: number) => Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))
const RED = [220, 40, 30, 255]
const BLUE = [30, 60, 210, 255]
const close = (actual: number[], expected: number[]) => actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= 10)

/** The module with every allocation and release counted. */
const counted = (lib: Libheif, overrides: Partial<Libheif> = {}) => {
  const count = { contexts: 0, contextsFreed: 0, handles: 0, handlesFreed: 0, images: 0, imagesFreed: 0 }
  const wrapped: Libheif = {
    ...lib,
    heif_context_alloc: () => {
      count.contexts++
      return lib.heif_context_alloc()
    },
    heif_context_free: context => {
      count.contextsFreed++
      lib.heif_context_free(context)
    },
    heif_js_context_get_primary_image_handle: context => {
      const handle = lib.heif_js_context_get_primary_image_handle(context)
      if (handle && !('code' in handle)) count.handles++
      return handle
    },
    heif_image_handle_release: handle => {
      count.handlesFreed++
      lib.heif_image_handle_release(handle)
    },
    heif_js_decode_image2: async (handle, colorspace, chroma) => {
      const image = await lib.heif_js_decode_image2(handle, colorspace, chroma)
      if (image && !('code' in image)) count.images++
      return image
    },
    heif_image_release: image => {
      count.imagesFreed++
      lib.heif_image_release(image)
    },
    ...overrides,
  }
  return { lib: wrapped, count }
}

describe('decodeRgba, on the libheif-js build the app ships', () => {
  test('the fixture: its size and one pixel in each band', async () => {
    const rgba = await decodeRgba(await libheif(), HARBOUR)
    expect([rgba?.width, rgba?.height]).toEqual([64, 48])
    expect(close(near(rgba!.data, 64, 8, 24), RED)).toBe(true)
    expect(close(near(rgba!.data, 64, 56, 24), BLUE)).toBe(true)
  })

  test('the container turns the picture: the left band is on top', async () => {
    const rgba = await decodeRgba(await libheif(), TURNED)
    expect([rgba?.width, rgba?.height]).toEqual([48, 64])
    expect(close(near(rgba!.data, 48, 40, 8), RED)).toBe(true)
    expect(close(near(rgba!.data, 48, 8, 56), BLUE)).toBe(true)
  })

  test('a truncated file and bytes that are not HEIF are refused', async () => {
    const lib = await libheif()
    expect(await decodeRgba(lib, HARBOUR.slice(0, 700))).toBe(null)
    expect(await decodeRgba(lib, new TextEncoder().encode('not a picture'))).toBe(null)
  })

  test('every object made is freed, decoded or refused', async () => {
    const { lib, count } = counted(await libheif())
    for (const bytes of [HARBOUR, TURNED, HARBOUR.slice(0, 700), new Uint8Array(3)]) await decodeRgba(lib, bytes)
    expect(count).toMatchObject({ contexts: 4, contextsFreed: 4 })
    expect(count.handles).toBeGreaterThanOrEqual(2)
    expect(count.handlesFreed).toBe(count.handles)
    expect(count.images).toBe(2)
    expect(count.imagesFreed).toBe(2)
  })

  test('a picture over 100 megapixels is refused before it is decoded, and freed', async () => {
    const { lib, count } = counted(await libheif(), { heif_image_handle_get_width: () => 20_000, heif_image_handle_get_height: () => 5_001 })
    expect(await decodeRgba(lib, HARBOUR)).toBe(null)
    expect(count).toEqual({ contexts: 1, contextsFreed: 1, handles: 1, handlesFreed: 1, images: 0, imagesFreed: 0 })
  })
})

describe('the decoder is let go once idle', () => {
  const timers = () => {
    const armed: { run: () => void, ms: number, live: boolean }[] = []
    const schedule = (run: () => void, ms: number) => {
      const entry = { run, ms, live: true }
      armed.push(entry)
      return () => {
        entry.live = false
      }
    }
    const fire = () => {
      for (const entry of armed.filter(each => each.live)) {
        entry.live = false
        entry.run()
      }
    }
    return { armed, schedule, fire, live: () => armed.filter(each => each.live).map(each => each.ms) }
  }

  test('30 s after the last decode the module is dropped, and the next decode loads it again and still decodes', async () => {
    const clock = timers()
    let loads = 0
    const cache = createIdleCache(() => {
      loads++
      return libheif()
    }, 30_000, clock.schedule)
    expect((await cache.use(lib => decodeRgba(lib, HARBOUR)))?.width).toBe(64)
    expect([cache.held(), loads, clock.live()]).toEqual([true, 1, [30_000]])
    expect((await cache.use(lib => decodeRgba(lib, TURNED)))?.width).toBe(48)
    expect([loads, clock.live()]).toEqual([1, [30_000]])
    clock.fire()
    expect(cache.held()).toBe(false)
    const again = await cache.use(lib => decodeRgba(lib, HARBOUR))
    expect([again?.width, again?.height, loads, cache.held()]).toEqual([64, 48, 2, true])
  })

  test('nothing is dropped while a decode runs, and a decode that starts cancels the pending drop', async () => {
    const clock = timers()
    let release = () => {}
    const waiting = new Promise<void>(resolve => {
      release = resolve
    })
    const cache = createIdleCache(async () => 'decoder', 30_000, clock.schedule)
    await cache.use(async () => {})
    expect(clock.live()).toEqual([30_000])
    const long = cache.use(() => waiting)
    expect(clock.live()).toEqual([])
    await cache.use(async () => {})
    expect([clock.live(), cache.held()]).toEqual([[], true])
    release()
    await long
    expect(clock.live()).toEqual([30_000])
  })

  test('a use that fails lets go at once', async () => {
    const clock = timers()
    const cache = createIdleCache(async () => 'decoder', 30_000, clock.schedule)
    await expect(cache.use(async () => {
      throw new Error('The decoder broke.')
    })).rejects.toThrow('broke')
    expect(cache.held()).toBe(false)
  })
})
