// A link promises that a photo does not say where it was taken, so a place must be gone from every part of the file that can hold it.
import type { Patch } from '../../src/media/place'
import type { Tag } from './bytes'

import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

import { describe as group, expect, test } from 'vite-plus/test'

import { describe } from '../../src/media/describe'
import { readExif, readTiff } from '../../src/media/exif'
import { readHeifExif, readHeifSize } from '../../src/media/heif'
import { readMovie } from '../../src/media/mp4'
import { patching, placePatches } from '../../src/media/place'
import { asciiTag, be32, be64, box, rationalTag, shortTag, tiff } from './bytes'

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0))
const be16 = (value: number) => [value >> 8, value & 0xff]
const le16 = (value: number) => be16(value).reverse()
const le32 = (value: number) => be32(value).reverse()
const zeros = (count: number) => Array<number>(count).fill(0)

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../e2e/media/${name}`, import.meta.url)))

/** The seconds of the latitude, which nothing else in these files is. */
const SECONDS = 2_190
const gps = (little: boolean) => [
  asciiTag(1, 'N'), rationalTag(2, [[35, 1], [39, 1], [SECONDS, 100]], little),
  asciiTag(3, 'E'), rationalTag(4, [[139, 1], [41, 1], [3_000, 100]], little),
  asciiTag(0x1d, '2024:05:05'),
]
const camera = (little: boolean, { place = gps(little), more = [], pixels = 0 }: { place?: Tag[] | null, more?: Tag[], pixels?: number } = {}) => tiff(little, {
  root: [asciiTag(0x010f, 'FUJIFILM'), asciiTag(0x0110, 'X100V'), shortTag(0x0112, 6, little), ...more],
  exif: [asciiTag(0x9003, '2024:05:06 07:08:09'), asciiTag(0x9011, '+09:00')],
  ...(place ? { gps: place } : {}),
}, pixels)
const KEPT = { takenAt: Date.UTC(2024, 4, 5, 22, 8, 9), zone: 540, orientation: 6, camera: 'FUJIFILM X100V' }

const XMP = `<x:xmpmeta><rdf:Description xmp:Rating="5" exif:GPSLatitude="35,39.365N" exif:GPSLongitude='139,41.5E'
 drone-dji:GpsLongtitude="+139.691667" drone-dji:LRFTargetLat="+35.39" drone-dji:RelativeAltitude="+12.30" hdrgm:Version="1.0">
<exif:GPSAltitude>401/10</exif:GPSAltitude><dc:title>Harbour</dc:title><exif:GPSMapDatum rdf:parseType="Literal">WGS-84</exif:GPSMapDatum>
</rdf:Description></x:xmpmeta>`
const PLACED = /gps|latitude|longt?itude|lrftarget|35.39|139|401|WGS/i

/** What editors write, with "Boats" for what is no place. */
const NAMED = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description photoshop:City="Rawai" photoshop:Headline="Boats" Iptc4xmpCore:Location='Rawai'>
<photoshop:Country>Thailand</photoshop:Country><Iptc4xmpExt:LocationName><rdf:Alt><rdf:li xml:lang="x-default">Rawai</rdf:li></rdf:Alt></Iptc4xmpExt:LocationName>
<Iptc4xmpExt:LocationId rdf:resource="http://example.com/Rawai"/><dc:title>Boats</dc:title></rdf:Description>
<rdf:Description photomechanic:CountryCode="Thailand" xmpDM:shotLocation="Rawai"/>
<iptcExt:LocationShown><rdf:Bag><rdf:li iptcExt:City="Rawai" iptcExt:CountryName="Thailand"/></rdf:Bag></iptcExt:LocationShown></x:xmpmeta>`
const dataset = (id: number, value: string) => [0x1c, 2, id, ...be16(value.length), ...ascii(value)]
const IPTC = [...dataset(5, 'Boats'), ...dataset(90, 'Rawai'), ...dataset(92, 'Rawai'), ...dataset(101, 'Thailand'), ...dataset(120, 'Boats')]
const NAMES = /Rawai|Thailand/

const segment = (marker: number, body: number[]) => [0xff, marker, ...be16(body.length + 2), ...body]
const exifSegment = (block: number[]) => segment(0xe1, [...ascii('Exif'), 0, 0, ...block])
const xmpSegment = (text: string) => segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii(text)])
const PIXELS = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]
const jpeg = (...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), ...PIXELS])

const readAt = (bytes: Uint8Array) => (offset: number, length: number) => Promise.resolve(bytes.slice(offset, offset + length))

/** Reads a file of `size` bytes that begins with `head` and has only spaces after. */
const padded = (head: readonly number[], size: number) => (offset: number, length: number) => {
  const bytes = new Uint8Array(Math.max(0, Math.min(length, size - offset))).fill(0x20)
  bytes.set(head.slice(offset, offset + bytes.length))
  return Promise.resolve(bytes)
}

const apply = async (bytes: Uint8Array<ArrayBuffer>, patches: readonly Patch[], step = 7) => {
  const stream = new ReadableStream<Uint8Array>({
    start: controller => {
      for (let at = 0; at < bytes.length; at += step) controller.enqueue(bytes.slice(at, at + step))
      controller.close()
    },
  })
  return new Uint8Array(await new Response(stream.pipeThrough(patching(patches))).arrayBuffer())
}

/** The file as a link hands it out. Its size never changes. */
const cleaned = async (bytes: Uint8Array<ArrayBuffer>) => {
  const patches = await placePatches(readAt(bytes), bytes.length)
  expect(patches?.length).toBeGreaterThan(0)
  const clean = await apply(bytes, patches!, bytes.length > 100_000 ? 4_099 : 7)
  expect(clean.length).toBe(bytes.length)
  return clean
}

/** One character for each byte. */
const textOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1')

/** How often `needle` stands in `bytes`. */
const count = (bytes: Uint8Array, needle: number[]) => textOf(bytes).split(String.fromCharCode(...needle)).length - 1

group('a JPEG', () => {
  test.for([['little', true], ['big', false]] as const)('loses its coordinates and keeps the rest, %s endian', async ([, little]) => {
    const file = jpeg(exifSegment(camera(little)))
    const seconds = little ? le32(SECONDS) : be32(SECONDS)
    expect(readExif(file).place).toBeDefined()
    expect(count(file, seconds)).toBe(1)
    const clean = await cleaned(file)
    expect(readExif(clean)).toEqual(KEPT)
    expect(count(clean, seconds)).toBe(0)
    expect(textOf(clean)).not.toContain('2024:05:05')
    expect(clean.slice(-PIXELS.length)).toEqual(new Uint8Array(PIXELS))
  })

  test('loses them from its XMP too, which stays well formed', async () => {
    const clean = textOf(await cleaned(jpeg(segment(0xe0, ascii('JFIF')), exifSegment(camera(true, { place: null })), xmpSegment(XMP))))
    expect(XMP).toMatch(PLACED)
    expect(clean).not.toMatch(PLACED)
    for (const kept of ['xmp:Rating="5"', 'drone-dji:RelativeAltitude="+12.30"', 'hdrgm:Version="1.0"', '<dc:title>Harbour</dc:title>', '</rdf:Description></x:xmpmeta>']) {
      expect(clean).toContain(kept)
    }
  })

  test('loses the names of places too', async () => {
    const thumbnail = [...ascii('8BIM'), 4, 12, 0, 0, ...be32(20), 0x1c, 2, 90, 0x40, 15, ...ascii('a small picture')]
    const photoshop = segment(0xed, [...ascii('Photoshop 3.0'), 0, ...ascii('8BIM'), 4, 4, 0, 0, ...be32(IPTC.length), ...IPTC, ...thumbnail])
    const clean = textOf(await cleaned(jpeg(xmpSegment(NAMED), photoshop)))
    expect(clean).not.toMatch(NAMES)
    expect(clean.match(/Boats/g)).toHaveLength(4)
    expect(clean).toContain('</x:xmpmeta>')
    expect(clean).toContain('a small picture')
  })

  test('that Windows has added room to in its GPS directory loses its coordinates', async () => {
    const file = jpeg(exifSegment(camera(true, { place: [...gps(true), { tag: 0xea1c, type: 7, count: 2_060, data: zeros(2_060) }] })))
    expect(count(await cleaned(file), le32(SECONDS))).toBe(0)
  })

  test.for([0, 8])('whose GPS pointer is %i, where there is no such directory, is left alone', async pointer => {
    const file = jpeg(exifSegment(camera(true, { place: null, more: [{ tag: 0x8825, type: 4, count: 1, data: le32(pointer) }] })))
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('whose GPS pointer leads to other bytes that read like a very long directory is left alone', async () => {
    const block = (pointer: number) => camera(true, { place: null, more: [{ tag: 0x8825, type: 4, count: 1, data: le32(pointer) }] })
    const file = jpeg(exifSegment([...block(block(0).length), ...Array.from({ length: 2_500 }, () => [1, 3, 5, 0]).flat()]))
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('loses them behind bytes that do not belong there, which every reader passes over', async () => {
    const file = jpeg(segment(0xe0, ascii('JFIF')), [0, 0], exifSegment(camera(true)))
    expect(readExif(await cleaned(file)).place).toBeUndefined()
    expect(count(await cleaned(file), le32(SECONDS))).toBe(0)
  })

  test.for([['little', true], ['big', false]] as const)('of two pictures, like a stereo camera\'s, loses them in both, %s endian', async ([, little]) => {
    const four = little ? le32 : be32
    const picture = [...jpeg(exifSegment(camera(true)))]
    const pictures = (at: number) => {
      const entry = (length: number, offset: number) => [...zeros(4), ...four(length), ...four(offset), ...zeros(4)]
      return segment(0xe2, [...ascii('MPF'), 0, ...tiff(little, { root: [{ tag: 0xb002, type: 7, count: 32, data: [...entry(at, 0), ...entry(picture.length, at)] }] })])
    }
    const first = jpeg(pictures(0), exifSegment(camera(true)))
    // The second is counted from the list, which is behind the start of the file, the segment's own start and its name.
    const file = new Uint8Array([...jpeg(pictures(first.length - 2 - 4 - 4), exifSegment(camera(true))), ...picture])
    expect(count(file, le32(SECONDS))).toBe(2)
    const clean = await cleaned(file)
    expect(count(clean, le32(SECONDS))).toBe(0)
    expect(readExif(clean.slice(first.length))).toEqual(KEPT)
  })

  test('without a place is left alone', async () => {
    const file = jpeg(exifSegment(camera(true, { place: null })), xmpSegment('<rdf:Description xmp:Rating="5"/>'))
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('whose Exif goes on in a second segment cannot be told', async () => {
    const block = camera(true, { more: [asciiTag(0x010e, 'x'.repeat(65_400))] })
    const file = jpeg(exifSegment(block.slice(0, 65_527)), exifSegment(block.slice(65_527)))
    expect(await placePatches(readAt(file), file.length)).toBe(null)
  })

  test('with an Exif segment of nothing but zeros is left alone', async () => {
    const file = jpeg(exifSegment(zeros(100)))
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('that begins behind very many bytes that do not belong there cannot be told', async () => {
    const file = jpeg(segment(0xe0, zeros(14)), zeros(5_000), exifSegment(camera(true)))
    expect(await placePatches(readAt(file), file.length)).toBe(null)
  })

  test('is read once, however many segments it has', async () => {
    const file = jpeg(...Array.from({ length: 50 }, () => segment(0xe2, zeros(200))), exifSegment(camera(true)))
    const asked: number[] = []
    const patches = await placePatches((offset, length) => {
      asked.push(offset)
      return readAt(file)(offset, length)
    }, file.length)
    expect(patches?.length).toBeGreaterThan(0)
    expect(asked).toEqual([0])
  })
})

group('other pictures', () => {
  test('a HEIC of the Mac\'s own encoder', async () => {
    const file = fixture('harbour-placed.heic')
    const { place, ...kept } = await readHeifExif(readAt(file), file.length)
    expect(place?.map(value => Number(value.toFixed(3)))).toEqual([12.582, 98.135])
    const clean = await cleaned(file)
    expect(await readHeifExif(readAt(clean), clean.length)).toEqual(kept)
    expect(kept.camera).toBe('Apple iPhone 15')
    expect(await readHeifSize(readAt(clean), clean.length)).toEqual({ width: 64, height: 48 })
    expect(count(file, be32(5_678))).toBe(1)
    expect(count(clean, be32(5_678))).toBe(0)
  })

  test('a HEIC without a place is left alone', async () => {
    const file = fixture('harbour.heic')
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('a HEIC whose Exif lies in two parts', async () => {
    const exif = [...be32(0), ...camera(false)]
    const [first, second] = [exif.slice(0, 40), exif.slice(40)]
    const type = box('ftyp', ascii('heic'), zeros(4))
    const meta = (at: number) => box('meta', zeros(4),
      box('iinf', zeros(4), be16(1), box('infe', [2, 0, 0, 0], be16(1), zeros(2), ascii('Exif'), [0])),
      box('iloc', zeros(4), [0x44, 0], be16(1), be16(1), be16(0), be16(2), be32(at), be32(first.length), be32(at + first.length + 8), be32(second.length)))
    const file = new Uint8Array([...type, ...meta(type.length + meta(0).length + 8), ...box('mdat', first, zeros(8), second)])
    expect(count(file, be32(SECONDS))).toBe(1)
    expect(count(await cleaned(file), be32(SECONDS))).toBe(0)
  })

  /** A HEIC of one item, Exif when nothing else is said, which it keeps in the box with its list. */
  const inside = (method: number, item: number[], { type = 'Exif\0', brand = 'heic' } = {}) => new Uint8Array([...box('ftyp', ascii(brand), zeros(4)), ...box('meta', zeros(4),
    box('iinf', zeros(4), be16(1), box('infe', [2, 0, 0, 0], be16(1), zeros(2), ascii(type))),
    box('iloc', [1, 0, 0, 0], [0x44, 0], be16(1), be16(1), be16(method), be16(0), be16(1), be32(3), be32(item.length)),
    box('idat', zeros(3), item)), ...box('mdat', zeros(16))])

  test.for([
    ['in the box with its list', [...be32(6), ...ascii('Exif'), 0, 0]],
    ['without the four bytes before it', []],
    ['without them, but with its name', [...ascii('Exif'), 0, 0]],
  ] as const)('a HEIC that has its Exif %s', async ([, before]) => {
    const file = inside(1, [...before, ...camera(false)])
    expect(count(file, be32(SECONDS))).toBe(1)
    expect(count(await cleaned(file), be32(SECONDS))).toBe(0)
  })

  test('a HEIC whose Exif lies in parts larger than any camera makes cannot be told', async () => {
    const length = 40 * 1_048_576
    const type = box('ftyp', ascii('heic'), zeros(4))
    const meta = (at: number) => box('meta', zeros(4),
      box('iinf', zeros(4), be16(1), box('infe', [2, 0, 0, 0], be16(1), zeros(2), ascii('Exif'), [0])),
      box('iloc', zeros(4), [0x44, 0], be16(1), be16(1), be16(0), be16(2), be32(at), be32(length), be32(at + length), be32(length)))
    const start = type.length + meta(0).length + 8
    const head = [...type, ...meta(start), ...be32(2 * length + 8), ...ascii('mdat')]
    expect(await placePatches(padded(head, start + 2 * length), start + 2 * length) === null).toBe(true)
  })

  test('a HEIC that goes by a name of its own', async () => {
    const file = inside(1, [...be32(0), ...camera(false)], { brand: 'miaf' })
    expect(count(await cleaned(file), be32(SECONDS))).toBe(0)
  })

  test('a HEIC with XMP, which goes whole when it is packed', async () => {
    const plain = textOf(await cleaned(inside(1, ascii(XMP), { type: 'mime\0application/rdf+xml\0' })))
    expect(plain).not.toMatch(PLACED)
    expect(plain).toContain('hdrgm:Version="1.0"')
    const packed = [...deflateSync(Buffer.from(XMP))]
    const clean = await cleaned(inside(1, packed, { type: 'mime\0application/rdf+xml\0deflate\0' }))
    expect(count(clean, zeros(packed.length))).toBe(1)
  })

  test('a HEIC whose Exif is put together from other items cannot be told', async () => {
    const file = inside(2, camera(false))
    expect(await placePatches(readAt(file), file.length)).toBe(null)
  })

  test.for([['with', [...ascii('Exif'), 0, 0]], ['without', []]] as const)('a WebP, %s the Exif header', async ([, header]) => {
    const chunk = (type: string, body: readonly number[]) => [...ascii(type), ...le32(body.length), ...body, ...zeros(body.length % 2)]
    const exif = [...header, ...camera(true)]
    const body = [...ascii('WEBP'), ...chunk('VP8X', zeros(10)), ...chunk('VP8 ', [1, 2, 3]), ...chunk('EXIF', exif), ...chunk('XMP ', ascii(XMP))]
    const file = new Uint8Array([...ascii('RIFF'), ...le32(body.length), ...body])
    const clean = await cleaned(file)
    const at = textOf(clean).indexOf('EXIF') + 8 + header.length
    expect(readTiff(clean.subarray(at, at + exif.length))).toEqual(KEPT)
    expect(textOf(clean)).not.toMatch(PLACED)
    expect(textOf(clean)).toContain('hdrgm:Version="1.0"')
  })

  const chunk = (type: string, body: readonly number[]) => [...be32(body.length), ...ascii(type), ...body, ...be32(crc32(new Uint8Array([...ascii(type), ...body])))]
  const IDAT = chunk('IDAT', [...ascii('tEXt'), 1, 2, 3])
  const png = (...chunks: number[][]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', zeros(13)), ...chunks.flat(), ...chunk('IEND', [])])
  const eXIf = chunk('eXIf', camera(false))
  const iTXt = chunk('iTXt', [...ascii('XML:com.adobe.xmp'), ...zeros(5), ...ascii(XMP)])

  /** Its chunks, whose checksums hold. */
  const chunksOf = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    const found: Array<[string, Uint8Array]> = []
    for (let at = 8; at < bytes.length;) {
      const length = view.getUint32(at)
      expect(view.getUint32(at + 8 + length)).toBe(crc32(bytes.subarray(at + 4, at + 8 + length)))
      found.push([textOf(bytes.subarray(at + 4, at + 8)), bytes.subarray(at + 8, at + 8 + length)])
      at += length + 12
    }
    return found
  }

  test.for([
    ['before its pixels', png(eXIf, iTXt, IDAT), ['IHDR', 'eXIf', 'iTXt', 'IDAT', 'IEND']],
    ['behind them', png(IDAT, iTXt, eXIf), ['IHDR', 'IDAT', 'iTXt', 'eXIf', 'IEND']],
  ] as const)('a PNG that says so %s', async ([, file, types]) => {
    const clean = await cleaned(file)
    expect(chunksOf(clean).map(([type]) => type)).toEqual(types)
    expect(readTiff(chunksOf(clean).find(([type]) => type === 'eXIf')![1])).toEqual(KEPT)
    expect(textOf(clean)).not.toMatch(PLACED)
    expect(textOf(clean)).toContain('hdrgm:Version="1.0"')
  })

  test.for([
    ['XMP that is packed', 'iTXt', [...ascii('XML:com.adobe.xmp'), 0, 1, 0, 0, 0, ...deflateSync(Buffer.from(XMP))]],
    ['Exif in digits', 'tEXt', [...ascii('Raw profile type exif'), 0, ...ascii(Buffer.from(camera(true)).toString('hex'))]],
    ['a chunk for each field', 'tEXt', [...ascii('exif:GPSLatitude'), 0, ...ascii('35/1, 39/1')]],
  ] as const)('a PNG loses %s whole', async ([, type, body]) => {
    const clean = chunksOf(await cleaned(png(chunk(type, body), chunk('tEXt', ascii('Title\0Boats')), IDAT)))
    expect(clean.map(([each]) => each)).toEqual(['IHDR', 'voId', 'tEXt', 'IDAT', 'IEND'])
    expect(clean[1]![1].every(byte => byte === 0)).toBe(true)
  })

  test.for(['GPS', 'GPS Position', 'gps_lat', 'gps:lat', 'Longitude', 'photoshop:City'])('a PNG loses a text by the name of %s', async name => {
    expect(textOf(await cleaned(png(chunk('tEXt', [...ascii(name), 0, ...ascii('35.39')]), IDAT)))).not.toContain('35.39')
  })

  test.for([
    ['bytes among its pixels that read like a text', chunk('IDAT', [...be32(20), ...ascii('tEXtexif:GPSLatitude'), 0, ...ascii('35N'), ...zeros(4)])],
    ['colours in digits', [...chunk('tEXt', [...ascii('Raw profile type icc'), 0, ...ascii('00ff')]), ...IDAT]],
  ] as const)('a PNG with %s is left alone', async ([, chunks]) => {
    const file = png([...chunks])
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  // A GIF takes its XMP in pieces of up to 255 bytes, as macOS writes it, or in one part with a tail that leads out of it.
  const pieces = (body: readonly number[], length = 255) => {
    const found: number[] = []
    for (let at = 0; at < body.length; at += length) found.push(Math.min(length, body.length - at), ...body.slice(at, at + length))
    return [...found, 0]
  }
  const TAIL = [1, ...Array.from({ length: 256 }, (_, index) => 255 - index), 0]
  const appPart = (name: string, body: readonly number[]) => [0x21, 0xff, 11, ...ascii(name), ...body]
  const xmpPart = (body: readonly number[]) => appPart('XMP DataXMP', body)
  const gif = (part: readonly number[], pixels: readonly number[] = [1, 2, 3], behind: readonly number[] = []) => new Uint8Array([
    ...ascii('GIF89a'), 2, 0, 2, 0, 0x80, 0, 0, ...zeros(6), 0x21, 0xf9, 4, ...zeros(5), ...part,
    0x2c, ...zeros(8), 0x81, ...zeros(12), 2, ...pieces(pixels), ...behind, 0x3b,
  ])

  test.for([['in pieces', true], ['in one part', false]] as const)('a GIF whose XMP is %s loses its places from it', async ([, isCut]) => {
    // A field goes over the end of a piece, or has a letter that could say how long one is, each time at another place.
    for (let pad = 180; pad < 260; pad++) {
      const text = ascii(XMP.replace('<rdf:', `${' '.repeat(pad)}<rdf:`))
      const body = isCut ? pieces(text) : [...text, ...TAIL]
      for (const file of [gif(xmpPart(body)), gif([], zeros(10_000), xmpPart(body))]) {
        const clean = await cleaned(file)
        const [start, length] = [textOf(file).indexOf('XMP DataXMP') + 11, body.length]
        const left = Array.from(textOf(clean).slice(start, start + length)).filter((_, index) => !isCut || index % 256 > 0).join('')
        expect(left).not.toMatch(PLACED)
        expect(left).toContain('hdrgm:Version="1.0"')
        const isRest = (index: number) => index < start || index >= start + length || (isCut && (index - start) % 256 === 0)
        expect(textOf(clean.filter((_, index) => isRest(index)))).toBe(textOf(file.filter((_, index) => isRest(index))))
      }
    }
  })

  test('a GIF loses them from every part of XMP, however its pieces are cut and its name is written', async () => {
    const parts = [xmpPart(pieces(ascii(XMP), 77)), xmpPart([...ascii(XMP), ...TAIL]), appPart('xmp dataxmp', pieces(ascii(XMP), 254))]
    const file = gif([], zeros(9_000), parts.flat())
    const clean = await cleaned(file)
    expect(textOf(clean)).not.toMatch(/35,|139,41|139\.69|WGS/)
    expect(textOf(clean).match(/Harbour/g)).toHaveLength(parts.length)
    expect(clean.at(-1)).toBe(0x3b)
  })

  // It takes XMP that is in one part for pieces, so the first byte of each is lost, out of names and values alike.
  test('a GIF loses all of its XMP when ImageMagick has written it again', async () => {
    for (let pad = 0; pad < 80; pad++) {
      const whole = [...ascii(XMP.replace('<rdf:', `${' '.repeat(pad)}<rdf:`)), ...TAIL]
      const found: number[] = []
      for (let at = 0, length = whole[0]; length; at += 1 + length, length = whole[at]) found.push(...whole.slice(at + 1, at + 1 + length))
      const file = (xmp: readonly number[]) => gif(appPart('xmp dataxmp', pieces(xmp)))
      expect(await cleaned(file(found))).toEqual(file(found.map(() => 0x20)))
    }
  })

  test.for(['MGKIPTC0000', 'MGK8BIM0000'])('a GIF of ImageMagick loses the names of places from its %s, and nothing else', async name => {
    const blank = [...dataset(5, 'Boats'), ...dataset(90, ' '.repeat(5)), ...dataset(92, ' '.repeat(5)), ...dataset(101, ' '.repeat(8)), ...dataset(120, 'Boats')]
    // A name goes over the end of a piece, each time at another place.
    for (let pad = 205; pad < 250; pad++) {
      const file = (names: readonly number[]) => gif(appPart(name, pieces([...dataset(120, 'x'.repeat(pad)), ...names])))
      expect(await cleaned(file(IPTC))).toEqual(file(blank))
    }
  })

  test('a part of a GIF that another program put there is left alone', async () => {
    const file = gif([...appPart('NETSCAPE2.0', [3, 1, 0, 0, 0]), ...appPart('ICCRGBG1012', pieces([...ascii(XMP), ...IPTC]))])
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })

  test('a GIF without a place is left alone, and so are pixels that read like one', async () => {
    const plain = '<x:xmpmeta xmp:Rating="5"/>'
    for (const file of [gif([]), gif(xmpPart(pieces(ascii(plain)))), gif([], xmpPart([...ascii(XMP), ...TAIL]))]) {
      expect(await placePatches(readAt(file), file.length)).toEqual([])
    }
  })

  test('a GIF of very many pieces can be told', async () => {
    const [head, size] = [gif([]).slice(0, -6), 80 * 1_048_576]
    const read = async (offset: number, length: number) => {
      const bytes = new Uint8Array(Math.min(length, size - offset)).fill(0xff)
      if (offset < head.length) bytes.set(head.subarray(offset, offset + bytes.length))
      return bytes
    }
    expect(await placePatches(read, size)).toEqual([])
  })

  // A signed record of how a picture was made. Nobody can change a part of it, so it goes whole.
  const signed = (place: string) => [...be32(200), ...ascii('jumb'), ...be32(30), ...ascii(`jumdc2pa{${place}"exif:Make":"Nikon"}`)]
  const GPS_CLAIM = signed('"exif:GPSLatitude":"35,39.365N",')
  const uuid = (body: number[]) => box('uuid', [0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28, 0x87, 0x7e, 0xc4, 0x81], body)
  const webp = (type: string, body: readonly number[]) => [...ascii(type), ...le32(body.length), ...body, ...zeros(body.length % 2)]
  const inEvery = (body: number[]) => ({
    JPEG: [...jpeg(segment(0xeb, body))],
    PNG: [...png(chunk('caBX', body), IDAT)],
    WebP: [...ascii('RIFF'), ...le32(20 + body.length + body.length % 2), ...ascii('WEBP'), ...webp('VP8 ', [1, 2, 3, 4]), ...webp('C2PA', body)],
    TIFF: tiff(false, { root: [asciiTag(0x010f, 'Nikon'), { tag: 0xcd41, type: 7, count: body.length, data: body }] }),
    HEIC: [...box('ftyp', ascii('heic'), zeros(4)), ...uuid(body), ...box('mdat', zeros(9))],
    MP4: [...box('ftyp', ascii('isom'), zeros(4)), ...uuid(body), ...box('moov', box('mvhd', zeros(100)))],
    'JPEG XL': [...box('JXL ', [0x0d, 0x0a, 0x87, 0x0a]), ...box('ftyp', ascii('jxl '), be32(0), ascii('jxl ')), ...box('jumb', body), ...box('jxlc', zeros(9))],
  })

  test.for(Object.keys(inEvery([])))('a %s loses Content Credentials that name a place, and keeps others', async kind => {
    const file = (body: number[]) => new Uint8Array(inEvery(body)[kind as keyof ReturnType<typeof inEvery>])
    expect(textOf(await cleaned(file(GPS_CLAIM)))).not.toMatch(/35,39|GPSLatitude|exif:Make/)
    expect(textOf(await cleaned(file(signed('"photoshop:City":"Rawai",'))))).not.toMatch(NAMES)
    // The last is written as CBOR.
    for (const place of ['"gps":{"lat":35.39},', '"exif:GPSAltitude":"35.39",', '\x63gps\xa1\x63lat\x6535.39']) expect(textOf(await cleaned(file(signed(place))))).not.toMatch(/35.39/)
    // Those of a camera have a small picture in them, whose bytes can be anything.
    for (const none of [signed(''), signed('"thumbnail":"\x8fGpS\x02",')]) expect(await placePatches(readAt(file(none)), file(none).length)).toEqual([])
  })

  test('a JPEG loses them from every segment they take', async () => {
    const file = jpeg(segment(0xeb, GPS_CLAIM.slice(0, 40)), segment(0xeb, GPS_CLAIM.slice(40)))
    expect(textOf(file)).toContain('39.365N')
    expect(textOf(await cleaned(file))).not.toContain('39.365N')
  })

  test('a JPEG XL that was a JPEG loses what it keeps to turn into that again, which can name a place', async () => {
    const start = [...box('JXL ', [0x0d, 0x0a, 0x87, 0x0a]), ...box('ftyp', ascii('jxl '), be32(0), ascii('jxl '))]
    const clean = await cleaned(new Uint8Array([...start, ...box('jbrd', IPTC), ...box('jxlc', zeros(9))]))
    expect(textOf(clean)).not.toMatch(NAMES)
    expect(textOf(clean)).toContain('jxlc')
  })

  test('a HEIC whose list of parts is larger than Drive reads cannot be told', async () => {
    const size = 5 * 1_048_576
    const head = [...box('ftyp', ascii('heic'), zeros(4)), ...be32(size), ...ascii('meta')]
    expect(await placePatches(padded(head, 16 + size), 16 + size)).toBe(null)
  })

  test('a JPEG XL', async () => {
    const start = [...box('JXL ', [0x0d, 0x0a, 0x87, 0x0a]), ...box('ftyp', ascii('jxl '), be32(0), ascii('jxl '))]
    const packed = box('brob', ascii('Exif'), Array<number>(40).fill(7))
    const clean = await cleaned(new Uint8Array([...start, ...box('Exif', be32(0), camera(false)), ...box('xml ', ascii(XMP)), ...packed, ...box('jxlc', zeros(300))]))
    const exif = textOf(clean).indexOf('Exif') + 8
    expect(readTiff(clean.subarray(exif, exif + camera(false).length))).toEqual(KEPT)
    expect(textOf(clean)).not.toMatch(PLACED)
    expect(textOf(clean)).toContain(textOf(new Uint8Array([...be32(52), ...ascii('free'), ...zeros(44), ...be32(308), ...ascii('jxlc')])))
  })
})

group('a camera\'s raw file', () => {
  test('keeps the rest', async () => {
    const file = new Uint8Array([...camera(true), ...Array<number>(500).fill(9)])
    const clean = await cleaned(file)
    expect(readTiff(clean)).toEqual(KEPT)
    expect(clean.slice(-500)).toEqual(file.slice(-500))
  })

  const inner = (little: boolean) => [...jpeg(exifSegment(camera(little)))]
  const canon = box('uuid', zeros(16), box('CMT1', tiff(true, { root: [asciiTag(0x010f, 'Canon')] })), box('CMT4', tiff(true, { root: gps(true) })))

  test.for([
    ['with its directories behind the pixels', camera(true, { pixels: 5_000_000 })],
    ['with a pointer of the type for directories', camera(true).with(8 + 2 + 4 * 12 + 2, 13)],
    ['of Olympus', [...ascii('IIRO'), ...camera(true).slice(4)]],
    ['of Panasonic, which has a JPEG with the same inside', [...ascii('IIU\0'), ...camera(true, { more: [{ tag: 0x2e, type: 7, count: inner(true).length, data: inner(true) }] }).slice(4)]],
    ['of Fujifilm, which has it in a JPEG', [...ascii('FUJIFILMCCD-RAW '), ...zeros(68), ...be32(200), ...be32(inner(true).length), ...zeros(108), ...inner(true), ...zeros(300)]],
    ['of Canon, built like a video', [...box('ftyp', ascii('crx '), be32(1), ascii('crx isom')), ...box('moov', canon), ...box('mdat', zeros(300))]],
  ] as const)('%s loses its coordinates', async ([, bytes]) => {
    const file = new Uint8Array(bytes)
    expect(count(file, le32(SECONDS))).toBeGreaterThan(0)
    expect(count(await cleaned(file), le32(SECONDS))).toBe(0)
  })

  test('loses its XMP\'s and IPTC\'s places, and so does the XMP an editor writes beside it', async () => {
    const more = [{ tag: 700, type: 1, count: NAMED.length, data: ascii(NAMED) }, { tag: 0x83bb, type: 7, count: IPTC.length, data: IPTC }]
    for (const file of [new Uint8Array(camera(true, { more })), new TextEncoder().encode(NAMED)]) {
      expect(textOf(file)).toMatch(NAMES)
      expect(textOf(await cleaned(file))).not.toMatch(NAMES)
    }
  })

  /** One that says its XMP has `length` bytes. */
  const withXmp = (length: number) => [...ascii('II'), 42, 0, ...le32(8), 1, 0, ...le16(700), ...le16(1), ...le32(length), ...le32(26), ...zeros(4), ...ascii(NAMED)]

  test('with the many megabytes of XMP that Photoshop can pile up loses its places', async () => {
    const patches = await placePatches(padded(withXmp(15 * 1_048_576), 21 * 1_048_576), 21 * 1_048_576)
    const start = textOf(patches![0]!.bytes.subarray(0, NAMED.length))
    expect(start).toMatch(/Boats/)
    expect(start).not.toMatch(NAMES)
  })

  test('that says it has more XMP than there is loses its places', async () => {
    expect(textOf(await cleaned(new Uint8Array(withXmp(65 * 1_048_576))))).not.toMatch(NAMES)
  })

  test.for([
    ['XMP', withXmp(65 * 1_048_576)],
    ['text in a PNG', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(65 * 1_048_576), ...ascii('tEXt')]],
    ['about a video', [...box('ftyp', ascii('isom')), ...be32(65 * 1_048_576), ...ascii('moov')]],
    ['Content Credentials', [...box('ftyp', ascii('jxl ')), ...be32(65 * 1_048_576), ...ascii('jumb')]],
    ['Exif in a HEIC', [...box('ftyp', ascii('heic')), ...box('meta', zeros(4), box('iinf', zeros(4), be16(1), box('infe', [2, 0, 0, 0], be16(1), zeros(2), ascii('Exif'), [0])),
      box('iloc', zeros(4), [0x44, 0], be16(1), be16(1), be16(0), be16(2), be32(0), be32(40 * 1_048_576), be32(0), be32(40 * 1_048_576)))]],
  ] as const)('or another file with more %s than can be looked at cannot be told', async ([, head]) => {
    expect(await placePatches(padded(head, 70 * 1_048_576), 70 * 1_048_576)).toBe(null)
  })
})

group('a video', () => {
  const mvhd = box('mvhd', zeros(4), be32(3_800_000_000), be32(0), be32(600), be32(6_000), zeros(80))
  const text = (value: string) => [...be16(value.length), ...be16(0x15c7), ...ascii(value)]
  const hdlr = (type: string) => box('hdlr', zeros(8), ascii(type), zeros(13))
  const keys = (...names: string[]) => box('keys', zeros(4), be32(names.length), ...names.map(name => box('mdta', ascii(name))))
  const item = (index: number, value: string) => [...be32(value.length + 24), ...be32(index), ...box('data', be32(1), be32(0), ascii(value))]
  const film = (...boxes: number[][]) => new Uint8Array([...box('ftyp', ascii('qt  '), be32(0)), ...box('mdat', zeros(300_000)), ...box('moov', mvhd, ...boxes)])

  const apple = [hdlr('mdta'), keys('com.apple.quicktime.make', 'com.apple.quicktime.location.ISO6709', 'com.apple.quicktime.location.accuracy.horizontal'),
    box('ilst', item(1, 'Apple'), item(2, '+12.5824+098.1348+010.000/'), item(3, '4.744980'))]

  test.for([
    ['of an Android phone', [box('udta', box('\xa9xyz', text('+12.5824+098.1348/')))]],
    ['of an iPhone', [box('meta', ...apple)]],
    ['in the MP4 form of the same', [box('meta', zeros(4), ...apple)]],
    ['of an older phone', [box('udta', box('loci', zeros(6), ascii('+12.5824+098.1348'), [0]))]],
    ['that says so on a track', [box('trak', box('tkhd', zeros(84)), box('udta', box('\xa9xyz', text('+12.5824+098.1348/'))))]],
    ['made by an editor', [box('udta', box('meta', zeros(4), hdlr('mdir'), box('ilst', box('\xa9xyz', box('data', zeros(8), ascii('+12.5824+098.1348/'))))))]],
    ['of the first phones of Apple', [box('udta', box('@xyz', text('+12.5824+098.1348/')))]],
    ['with an editor\'s XMP', [box('udta', box('XMP_', ascii('<rdf:Description exif:GPSLatitude="+12.5824"/>')))]],
    ['with a long name among its keys', [box('meta', hdlr('mdta'), keys('a'.repeat(200_000), 'location'), box('ilst', item(2, '+12.5824')))]],
  ] as const)('%s', async ([, boxes]) => {
    const file = film(...boxes.map(each => [...each]), box('udta', box('\xa9too', text('a tool'))))
    const clean = await cleaned(file)
    expect(textOf(file)).toContain('+12.5824')
    expect(textOf(clean)).not.toMatch(/12\.58|98\.13|4\.7449/)
    expect(await readMovie(readAt(clean), clean.length)).toEqual(await readMovie(readAt(file), file.length))
    expect(textOf(clean)).toContain('a tool')
  })

  test.for([
    ['with what it says of itself first', [box('moov', mvhd)], []],
    ['that has not said a thing by then', [], null],
  ] as const)('of very many parts, %s, is not read to its end', async ([, first, answer]) => {
    const file = new Uint8Array([...box('ftyp', ascii('iso5'), be32(0)), ...first.flat(), ...Array.from({ length: 1_500 }, () => box('mdat', zeros(1_000))).flat()])
    let read = 0
    expect(await placePatches((offset, length) => {
      read += Math.min(length, file.length - offset)
      return readAt(file)(offset, length)
    }, file.length)).toEqual(answer)
    expect(read).toBeLessThan(file.length / 2)
  })

  // What ffmpeg writes when it puts a phone's clip into a file of that kind.
  test.for([
    ['Matroska or WebM', [0x1a, 0x45, 0xdf, 0xa3], [0x45, 0xa3, 0x88, ...ascii('LOCATION'), 0x44, 0x87, 0x92, ...ascii('+12.5824+098.1348/')]],
    ['FLV', [...ascii('FLV'), 1, 5, 0, 0, 0, 9], [...be16(8), ...ascii('location'), 2, ...be16(26), ...ascii('+12.5824+098.1348+010.000/')]],
  ] as const)('of another kind, %s, loses the position from its tags at either end', async ([, head, tag]) => {
    const rest = [...ascii('ENCODER Lavf62 +12.5 -3/'), ...zeros(3_000_000)]
    for (const file of [[...head, ...tag, ...rest], [...head, ...rest, ...tag]].map(bytes => new Uint8Array(bytes))) {
      const clean = textOf(await cleaned(file))
      expect(clean).not.toMatch(/12\.5824|098\.1348/)
      expect(clean).toMatch(/location/i)
      expect(clean).toContain('ENCODER Lavf62 +12.5 -3/')
    }
  })

  test('with a box of a 64 bit size, which stays as it is', async () => {
    const clean = await cleaned(film(box('udta', [...be32(1), ...ascii('\xa9xyz'), ...be64(34), ...ascii('+12.5824+098.1348/')])))
    expect(textOf(clean)).toContain(textOf(new Uint8Array([...be32(1), ...ascii('free'), ...be64(34), ...zeros(18)])))
  })

  test.for([
    ['Canon', box('CNTH', box('CNDA', jpeg(exifSegment(camera(false)))))],
    ['Ricoh', box('RICO', exifSegment(camera(true)))],
    ['Panasonic', box('PANA', zeros(0x4080), jpeg(exifSegment(camera(true))))],
  ] as const)('of %s that has a photo\'s whole Exif', async ([, block]) => {
    const clean = await cleaned(film(box('udta', block)))
    expect(count(clean, le32(SECONDS)) + count(clean, be32(SECONDS))).toBe(0)
    expect(textOf(clean)).toContain('2024:05:06 07:08:09')
  })

  const SONY = `<NonRealTimeMeta xmlns="urn:schemas-professionalDisc:nonRealTimeMeta:ver.2.00"><Device modelName="ILCE-7M4"/>
    <AcquisitionRecord><Group name="CameraUnitMetadataSet"><Item name="IrisFNumber" value="3.5"/></Group><Group name="ExifGPS">
    <Item name="LatitudeRef" value="N"/><Item name="Latitude" value="12:34:56.789"/></Group></AcquisitionRecord></NonRealTimeMeta>`

  test('of Sony, and the file its camera writes beside it, lose only the position from their XML', async () => {
    const xml = box('meta', zeros(4), hdlr('nrtm'), box('xml ', zeros(4), ascii(SONY)))
    for (const file of [new Uint8Array([...film(), ...xml]), new TextEncoder().encode(`\ufeff<?xml version="1.0" encoding="UTF-8"?>\n${SONY}`)]) {
      const clean = textOf(await cleaned(file))
      expect(clean).not.toMatch(/ExifGPS|Latitude|12:34/)
      expect(clean).toMatch(/ILCE-7M4[^]*IrisFNumber[^]*<\/Group> *<\/AcquisitionRecord>/)
    }
  })

  test('with XMP in a box of its own', async () => {
    const file = new Uint8Array([...film(), ...box('uuid', zeros(16), ascii(XMP))])
    expect(textOf(await cleaned(file))).not.toMatch(PLACED)
  })

  test('without a place is left alone, and its pictures are not read', async () => {
    const file = film(box('udta', box('\xa9too', text('a tool'))))
    let read = 0
    expect(await placePatches((offset, length) => {
      read += Math.min(length, file.length - offset)
      return readAt(file)(offset, length)
    }, file.length)).toEqual([])
    expect(read).toBeLessThan(file.length)
  })

  const clip = [...film(box('udta', box('\xa9xyz', text('+12.5824+098.1348/'))))]
  const item9 = Array<number>(9).fill(0x41)

  test.for([
    ['of an older phone', `<rdf:Description GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${clip.length}"/>`, []],
    ['behind another part', `<Container:Item Item:Semantic="Primary" Item:Length="0"/><Container:Item Item:Semantic="GainMap" Item:Length="9"/>
      <Container:Item Item:Semantic="MotionPhoto" Item:Length="${clip.length}"/>`, item9],
    ['before another part', `<Container:Item Item:Semantic="MotionPhoto" Item:Length="${clip.length}"/><Container:Item Item:Length="9"/>`, [], item9],
    ['whose XMP another tool has written', `<GItem:Semantic>MotionPhoto</GItem:Semantic><GItem:Length>${clip.length}</GItem:Length>`, []],
  ] as const)('inside a motion photo %s', async ([, xmp, before, after = []]) => {
    const file = new Uint8Array([...jpeg(xmpSegment(xmp)), ...before, ...clip, ...after])
    const clean = await cleaned(file)
    expect(textOf(file)).toContain('+12.5824')
    expect(textOf(clean)).not.toMatch(/12\.58|98\.13/)
    const picture = file.length - clip.length - after.length
    expect(clean.slice(0, picture)).toEqual(file.slice(0, picture))
    expect(clean.slice(file.length - after.length)).toEqual(file.slice(file.length - after.length))
  })

  test('inside a HEIC motion photo', async () => {
    const picture = fixture('harbour.heic')
    const file = new Uint8Array([...picture, ...box('mpvd', clip)])
    const clean = await cleaned(file)
    expect(textOf(clean)).not.toMatch(/12\.58|98\.13/)
    expect(clean.slice(0, picture.length)).toEqual(picture)
  })
})

group('what Google Takeout writes beside a photo', () => {
  const beside = (place: object) => new TextEncoder().encode(JSON.stringify({
    title: '港.jpg', photoTakenTime: { timestamp: '1714946889' }, geoData: { latitude: 0, ...place }, geoDataExif: { ...place, altitude: -3.5, latitudeSpan: 0 }, imageViews: '35',
  }, null, 2))

  test('loses its coordinates and stays the same otherwise', async () => {
    const clean = await cleaned(beside({ latitude: -35.6612345, longitude: 1.39e2 }))
    expect(JSON.parse(new TextDecoder().decode(clean))).toEqual({
      title: '港.jpg', photoTakenTime: { timestamp: '1714946889' }, geoData: { latitude: 0, longitude: 0 },
      geoDataExif: { latitude: 0, longitude: 0, altitude: 0, latitudeSpan: 0 }, imageViews: '35',
    })
  })

  test('loses the places a person has put into an album', async () => {
    const album = (name: string, description: string, latitudeE7: number) => ({
      title: 'Holidays', access: 'protected', date: { timestamp: '1714946889' },
      enrichments: [
        { narrativeEnrichment: { text: 'Day 1 :} {"latitude' } },
        { locationEnrichment: { location: [{ name, description, latitudeE7, longitudeE7: 0 }] } },
        { mapEnrichment: { origin: { name, latitudeE7 }, destination: { name, latitudeE7 } } },
        { narrativeEnrichment: { text: 'Day 2' } },
      ],
    })
    const clean = await cleaned(new TextEncoder().encode(JSON.stringify(album('海 "Rawai" }', 'Phuket', 77_700_123), null, 2)))
    expect(JSON.parse(new TextDecoder().decode(clean))).toEqual(album(' '.repeat(15), ' '.repeat(6), 0))
  })

  test.for([
    ['the start of a place', '"geoData":{"latitude":1,'.repeat(40_000)],
    ['the start of a text', '\\"'.repeat(80_000)],
    ['the start of a text, cut short', `${'\\"'.repeat(80_000)}\\`],
    ['the start of a text, with a line broken in it', `${'\\"'.repeat(80_000)}\\\n`],
  ])('that is nothing but %s again and again is done at once', async ([, text]) => {
    const file = new TextEncoder().encode(`{"photoTakenTime":{${text}`)
    const start = performance.now()
    expect(await placePatches(readAt(file), file.length)).toEqual([])
    expect(performance.now() - start).toBeLessThan(2_000)
  })

  test.for([
    ['has none', '{"title":"a.jpg","photoTakenTime":{},"geoData":{"latitude":0.0,"longitude":0.0,"altitude":0.0}}'],
    ['is another JSON', '{"cities":[{"name":"Rawai","latitude":7.77,"longitude":98.32}]}'],
    ['is someone\'s own with a field of that name', '{"shops":[{"name":"North","geoData":{"lat":41.9,"lng":12.5}}]}'],
    ['is far larger than those are', `{"photoTakenTime":{},"geoData":{"latitude":7.77},"more":"${'a'.repeat(1_048_576)}"}`],
  ])('is left alone when it %s', async ([, text]) => {
    const file = new TextEncoder().encode(text)
    expect(await placePatches(readAt(file), file.length)).toEqual([])
  })
})

group('any file', () => {
  const files: Array<[string, Uint8Array<ArrayBuffer>]> = [
    ['a JPEG', jpeg(exifSegment(camera(true)), xmpSegment(XMP))],
    ['a HEIC', fixture('harbour-placed.heic')],
    ['a raw file', new Uint8Array(camera(false))],
  ]

  test.for(files)('%s cut short anywhere is no failure', async ([, file]) => {
    for (let end = 0; end < file.length; end++) await placePatches(readAt(file.slice(0, end)), end)
  })

  test.for(files)('%s with a byte wrong anywhere is written over only within itself', async ([, file]) => {
    for (let at = 0; at < Math.min(file.length, 900); at++) {
      for (const value of [0, 0x7f, 0xff]) {
        const broken = file.slice()
        broken[at] = value
        for (const patch of await placePatches(readAt(broken), broken.length) ?? []) {
          expect(patch.at).toBeGreaterThanOrEqual(0)
          expect(patch.at + patch.bytes.length).toBeLessThanOrEqual(broken.length)
        }
      }
    }
  })

  test('is written over the same however it arrives', async () => {
    const file = files[0]![1]
    const patches = (await placePatches(readAt(file), file.length))!
    const whole = await apply(file, patches, file.length)
    for (const step of [1, 2, 13, 100]) expect(await apply(file, patches, step)).toEqual(whole)
  })

  test('that cannot be read rejects, so nobody takes it for one without a place', async () => {
    await expect(placePatches(() => Promise.reject(new Error('offline')), 1_000)).rejects.toThrow('offline')
  })

  test.for([
    ['a long run of letters', 'a'.repeat(60_000)],
    ['a long name', `${'a'.repeat(30_000)}:${'b'.repeat(30_000)}`],
    ['many names', 'a:gps '.repeat(10_000)],
    ['quotes that never close', 'a:gps="'.repeat(8_000)],
    ['elements that never close', '<a:gps>'.repeat(8_000)],
    ['elements that never end', '<a:gps '.repeat(8_000)],
  ])('XMP with %s takes no time', async ([, text]) => {
    const file = jpeg(xmpSegment(text!.slice(0, 65_000)))
    const start = performance.now()
    await placePatches(readAt(file), file.length)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  test.for([
    ['a WebP with very many fields', () => {
      const xmp = ascii('a:gps="" '.repeat(300_000))
      return new Uint8Array(Buffer.concat([[...ascii('RIFF'), ...le32(12 + xmp.length), ...ascii('WEBPXMP '), ...le32(xmp.length)], xmp].map(part => Buffer.from(part))))
    }],
    ['a PNG whose pixels read like its texts', () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(800_000), ...ascii('IDAT'), ...ascii('\x00\x03\x00\x00tEXt'.repeat(100_000)), ...zeros(200_000)])],
  ] as const)('%s takes no time and no failure', async ([, make]) => {
    const file = make()
    const start = performance.now()
    await placePatches(readAt(file), file.length)
    expect(performance.now() - start).toBeLessThan(3_000)
  })

  test('that a storage answers less of than there is cannot be told', async () => {
    const file = jpeg(segment(0xe0, zeros(3_000)), exifSegment(camera(true)))
    expect(await placePatches((offset, length) => readAt(file.slice(0, 2_000))(offset, length), file.length)).toBe(null)
  })

  /** `tags` entries of one kind, which all lead to the `length` bytes at `at`. */
  const directory = (tags: number, tag: number, at: number, length: number) =>
    [...ascii('II'), 42, 0, ...le32(8), ...le16(tags), ...Array.from({ length: tags }, () => [...le16(tag), ...le16(7), ...le32(length), ...le32(at)]).flat(), ...zeros(4)]

  // It has 500 pictures of 500 pictures each, all in the same bytes. With a third level nobody would live to see it end.
  test('that leads to itself again and again is given up soon', async () => {
    let file: number[] = [...jpeg(exifSegment(camera(true)))]
    for (let level = 0; level < 2; level++) {
      const start = 8 + 2 + 500 * 12 + 4
      file = [...jpeg(exifSegment([...directory(500, 0x2e, start, file.length), ...file]))]
    }
    const bytes = new Uint8Array(file)
    const start = performance.now()
    expect(await placePatches(readAt(bytes), bytes.length)).toBe(null)
    expect(performance.now() - start).toBeLessThan(4_000)
  })

  test('with more XMP than is looked at cannot be told, rather than keep a place behind that', async () => {
    const length = 65 * 1_048_576
    const file = padded([...ascii('RIFF'), ...le32(length + 12), ...ascii('WEBPXMP '), ...le32(length)], length + 20)
    expect(await placePatches(file, length + 20)).toBe(null)
  })

  // Of each part only the first 8 bytes are asked for, but the request for them brings more.
  test('whose parts lie far apart is given up before most of it was fetched', async () => {
    const step = 300_000
    const size = 12 + 2_000 * step
    const part = [...ascii('JUNK'), ...le32(step - 8)]
    let fetched = 0
    const read = (offset: number, length: number) => {
      const bytes = new Uint8Array(Math.max(0, Math.min(length, size - offset)))
      fetched += bytes.length
      if (offset === 0) bytes.set([...ascii('RIFF'), ...le32(size - 8), ...ascii('WEBP'), ...part])
      else if ((offset - 12) % step === 0) bytes.set(part.slice(0, bytes.length))
      return Promise.resolve(bytes)
    }
    expect(await placePatches(read, size)).toBe(null)
    expect(fetched).toBeLessThan(300 * 1_048_576)
  })

  test('that starts with a page of another format, and has its XMP in it, is not taken for XMP', async () => {
    const head = ascii('%PDF-1.6 <?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"/>')
    const size = 65 * 1_048_576
    expect(await placePatches(padded(head, size), size)).toEqual([])
  })

  /** Exif that names one GPS directory `pointers` times, which has `values` values, all the same `length` bytes at the start. */
  const pointing = (pointers: number, values: number, length: number) => [
    ...ascii('II'), 42, 0, ...le32(8), ...le16(pointers),
    ...Array.from({ length: pointers }, () => [...le16(0x8825), ...le16(4), ...le32(1), ...le32(14 + pointers * 12)]).flat(), ...zeros(4),
    ...le16(values), ...Array.from({ length: values }, (_, index) => [...le16(index % 32), ...le16(7), ...le32(length), ...le32(0)]).flat(), ...zeros(length),
  ]

  test.for([
    ['a GPS directory of more values than there are kinds', pointing(1, 33, 1)],
    ['values of a position that are all the same bytes', pointing(1, 32, 4_096)],
    ['very many ways to one GPS directory', pointing(500, 32, 4_096)],
  ] as const)('that has %s cannot be told, rather than take far more memory than its size', async ([, exif]) => {
    const file = jpeg(exifSegment(exif))
    expect(await placePatches(readAt(file), file.length)).toBe(null)
  })

  test('that names one large part many times takes little memory', async () => {
    const xmp = Buffer.concat([Buffer.from('<x a:gps="1"/>'), Buffer.alloc(4 * 1_048_576, 0x20)])
    const head = Buffer.from(directory(100, 700, 8 + 2 + 100 * 12 + 4, xmp.length))
    const file = new Uint8Array(Buffer.concat([head, xmp]))
    const patches = await placePatches(async (at, length) => file.subarray(at, at + length), file.length)
    expect(patches).toBe(null)
  })

  test('what the app reads of a photo has no place after', async () => {
    const file = files[0]![1]
    const before = await describe(new Blob([file]), 0, 0, () => Promise.resolve(null))
    const after = await describe(new Blob([await cleaned(file)]), 0, 0, () => Promise.resolve(null))
    expect(before?.place).toBeDefined()
    expect({ ...after, place: before?.place }).toEqual(before)
  })
})
