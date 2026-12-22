import type { Box, ReadAt } from './boxes'

import { SNIFF_BYTES, sniffInline } from '../domain/sniff'
import { child, children, topBoxes, typeOf, u32 } from './boxes'
import { TYPE_SIZES } from './exif'
import { readMetadataItems } from './heif'

/** Bytes that take the place of a file's own from `at` on. */
export type Patch = { at: number, bytes: Uint8Array<ArrayBuffer> }

type Find = (read: ReadAt, size: number) => Promise<Patch[]>

const BLOCK = 262_144
const MAX_READ = 256 * 1_048_576
const MAX_METADATA = 64 * 1_048_576
const MAX_TAKEOUT = 1_048_576
const MAX_TAGS = 512
const MAX_GPS_VALUE = 4_096
const MAX_TOP_BOXES = 100
const MAX_LATE_CHUNKS = 100
const MAX_STRAY = 4_096
const EXIF_HEADER = 'Exif\0\0'
// What a file made of boxes begins with: an MP4, MOV, HEIF or JPEG XL.
const FIRST_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'JXL '])

// A field of XMP, written as an attribute or as an element: coordinates in any vocabulary (`exif:GPSLatitude`,
// `drone-dji:GpsLongtitude`, `drone-dji:LRFTargetLat`), and the names of places that editors write.
const FIELD = '(?:[\\w-]{1,40}:\\w{0,40}(?:gps|latitude|longt?itude|lrftarget)\\w{0,40}'
  + '|(?:photoshop|photomechanic|iptc\\w{0,15}):(?:city|state|provincestate|country\\w{0,10}|sublocation|worldregion|location\\w{0,10})'
  + '|xmpdm:shotlocation)'
// The last is no XMP but what Sony writes in its videos and beside them.
const XMP_PLACE = new RegExp(`\\b${FIELD}\\s*=\\s*(?:"[^"]*"|'[^']*')|<(${FIELD})(?:\\s[^<>]*)?(?:/>|>[^]{0,2000}?</\\1\\s*>)`
  + '|<group\\s+name="exifgps"\\s*>[^]{0,5000}?</group\\s*>', 'gi')
// The numbers under which IPTC keeps the same names.
const IPTC_PLACES = new Set([26, 27, 90, 92, 95, 100, 101])
// How long each part behind the picture is, in the XMP of a motion photo.
const BEHIND = /\b(?:\w{0,20}Item:Length|\w{1,20}:MicroVideoOffset)(?:\s*=\s*["']|>)(\d{1,15})/g
const NAMED_PLACE = /gps|latitude|longt?itude/i

const unseen = new Error('This file is too large or too tangled to tell where it says its place.')

const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)

/**
 * Reads ahead, since a walk over a file's parts asks for a few bytes at a time and each ask can be a request. All of it
 * ends at some point, also in a file whose parts lead to each other in circles.
 */
const buffered = (read: ReadAt, size: number): ReadAt => {
  let at = 0
  let held: Uint8Array = new Uint8Array()
  let left = MAX_READ
  return async (offset, length) => {
    const [start, end] = [Math.min(size, offset), Math.min(size, offset + length)]
    left -= 1_024 + end - start
    if (left < 0) throw unseen
    if (start < at || end > at + held.length) {
      held = await read(start, Math.min(size - start, Math.max(length, BLOCK)))
      at = start
      left -= held.length
    }
    return held.subarray(start - at, end - at)
  }
}

/** What `find` finds in the `size` bytes from `start` on, which it reads and writes as a file of its own. */
const within = async (read: ReadAt, start: number, size: number, find: Find): Promise<Patch[]> => {
  const inner: ReadAt = (at, length) => read(start + Math.min(at, size), Math.max(0, Math.min(length, size - at)))
  return (await find(inner, size))
    .filter(({ at }) => at < size)
    .map(({ at, bytes }) => ({ at: start + at, bytes: bytes.subarray(0, size - at) }))
}

/** Blanks each part that `find` names, with spaces, so XMP stays well formed. */
const blanking = (find: (bytes: Uint8Array) => Array<[at: number, length: number]>): Find => async (read, size) => {
  // A size past the end of the file is a broken one.
  if (size > MAX_METADATA && (await read(MAX_METADATA, 1)).length > 0) throw unseen
  const bytes = (await read(0, Math.min(size, MAX_METADATA))).slice()
  const found = find(bytes)
  for (const [at, length] of found) bytes.fill(0x20, at, at + length)
  return found.length > 0 ? [{ at: 0, bytes }] : []
}

const inXmp = blanking(bytes => [...latin1(bytes).matchAll(XMP_PLACE)].map(({ index, 0: field }) => [index, field.length]))

const inIptc = blanking(bytes => {
  const found: Array<[number, number]> = []
  for (let at = bytes.indexOf(0x1c); at >= 0; at = bytes.indexOf(0x1c, at + 1)) {
    // The length has two bytes, of which the name of a place needs one.
    const [, record, id = 0, high, length = 0] = bytes.subarray(at, at + 5)
    if (record === 2 && high === 0 && IPTC_PLACES.has(id)) found.push([at + 5, length])
  }
  return found
})

/** What Google Takeout writes beside a photo: each number about its place becomes a zero. */
const inTakeout: Find = async (read, size) => {
  if (size > MAX_TAKEOUT) return []
  return [...latin1(await read(0, size)).matchAll(/"geoData(?:Exif)?"\s*:\s*\{[^{}]*\}/g)].flatMap(({ index, 0: place }) =>
    [...place.matchAll(/-?\d[\d.eE+-]*/g)].filter(([number]) => Number(number) !== 0)
      .map(number => ({ at: index + number.index, bytes: new TextEncoder().encode('0'.padEnd(number[0].length)) })))
}

/** Reads the directories of a TIFF, the first one at once, with where the value of each tag lies. */
const tiffOf = async (read: ReadAt) => {
  const little = (await read(0, 1))[0] === 0x49
  const view = async (at: number, length: number) => {
    const bytes = await read(at, length)
    return bytes.length === length ? new DataView(bytes.buffer, bytes.byteOffset, length) : null
  }
  const directory = async (at: number) => {
    const count = (await view(at, 2))?.getUint16(0, little) ?? 0
    const table = count > MAX_TAGS ? null : await view(at + 2, count * 12)
    return table ? Array.from({ length: count }, (_, index) => {
      const [entry, value] = [index * 12, table.getUint32(index * 12 + 8, little)]
      const length = (TYPE_SIZES[table.getUint16(entry + 2, little)] ?? 0) * table.getUint32(entry + 4, little)
      return { tag: table.getUint16(entry, little), value, at: length > 4 ? value : at + 10 + entry, length }
    }) : []
  }
  return { little, view, directory, first: await directory((await view(4, 4))?.getUint32(0, little) ?? 0) }
}

/** Exif, or a photo that is a TIFF: its GPS directory with each value that points at, and its XMP and IPTC. */
const inTiff: Find = async read => {
  const { directory, first } = await tiffOf(read)
  const patches: Patch[] = []
  for (const { tag, value, at, length } of first) {
    if (tag === 700) patches.push(...await within(read, at, length, inXmp))
    // IPTC, and Photoshop's own block, which holds it too.
    if (tag === 0x83bb || tag === 0x8649) patches.push(...await within(read, at, length, inIptc))
    // Panasonic's raw files have a JPEG that says it all once more.
    if (tag === 0x2e) patches.push(...await within(read, at, length, inJpeg))
    if (tag !== 0x8825) continue
    const gps = await directory(value)
    // Where a camera has no position some leave a pointer that leads elsewhere, and blanking what is there would break the photo.
    if ((gps[0]?.tag ?? Infinity) > 31) continue
    for (const range of [{ at: value, length: 2 + gps.length * 12 }, ...gps.filter(each => each.length <= MAX_GPS_VALUE)]) {
      patches.push({ at: range.at, bytes: new Uint8Array(range.length) })
    }
  }
  return patches
}

/** Exif behind four bytes that say how much further it starts, as HEIF and JPEG XL keep it. */
const inExifItem: Find = async (read, size) => {
  const start = 4 + (u32(await read(0, 4), 0) ?? 0)
  // Some leave the four bytes out.
  return start > size ? inBlock(read, size) : within(read, start, size - start, inTiff)
}

/** Exif when it says so or starts like it, XMP otherwise. */
const inBlock: Find = async (read, size) => {
  const start = latin1(await read(0, 6)) === EXIF_HEADER ? 6 : 0
  return start || /^(?:II\*\0|MM\0\*)/.test(latin1(await read(0, 4))) ? within(read, start, size - start, inTiff) : inXmp(read, size)
}

/** Where the pictures behind the first one lie, by the list at `start` that a JPEG of several has, like a stereo camera's. */
const picturesOf = async (read: ReadAt, start: number) => {
  const { little, view, first } = await tiffOf((at, length) => read(start + at, length))
  const list = first.find(({ tag }) => tag === 0xb002)
  const table = list && await view(list.at, list.length)
  const pictures: Array<[at: number, length: number]> = []
  for (let at = 16; table && at + 16 <= table.byteLength; at += 16) {
    pictures.push([start + table.getUint32(at + 8, little), table.getUint32(at + 4, little)])
  }
  return pictures
}

const inJpeg: Find = async (read, size) => {
  const patches: Patch[] = []
  const behind: number[] = []
  const pictures: Array<[at: number, length: number]> = []
  let stray = 0
  for (let at = 2; at + 4 <= size;) {
    const [first, marker = 0, high = 0, low = 0] = await read(at, 4)
    const length = Math.max(2, (high << 8) | low)
    // Every reader passes over bytes that do not belong here.
    if (first !== 0xff || marker === 0xff) {
      if (++stray > MAX_STRAY) break
      at++
    } else if (marker === 0xda || marker === 0xd9) break
    else if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) at += 2
    else {
      if (marker === 0xe1) {
        patches.push(...await within(read, at + 4, length - 2, inBlock))
        behind.push(...[...latin1(await read(at + 4, length - 2)).matchAll(BEHIND)].map(([, count]) => Number(count)))
      }
      if (marker === 0xed) patches.push(...await within(read, at + 4, length - 2, inIptc))
      if (marker === 0xe2 && latin1(await read(at + 4, 4)) === 'MPF\0') pictures.push(...await picturesOf(read, at + 8))
      at += 2 + length
    }
  }
  for (const [at, length] of pictures) patches.push(...await within(read, at, length, inFile))
  let start = size
  for (const length of behind.reverse()) {
    start -= length
    if (start > 0) patches.push(...await within(read, start, length, inFile))
  }
  return patches
}

const crc32 = (bytes: Uint8Array) => {
  let crc = ~0
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return ~crc >>> 0
}

/** What a chunk (its type and its data) becomes, `null` when it does not say where the photo was taken. */
const cleanChunk = async (chunk: Uint8Array): Promise<Uint8Array | null> => {
  const type = typeOf(chunk, 0)
  const [keyword = '', compressed] = type === 'eXIf' ? [] : latin1(chunk.subarray(4)).split('\0', 2)
  const clean = chunk.slice()
  // Metadata that is packed or written out in digits goes whole and unread: a chunk of a type nobody knows is passed over.
  if (NAMED_PLACE.test(keyword) || /^Raw profile type (?!ic[cm])/.test(keyword) || (keyword === 'XML:com.adobe.xmp' && compressed?.[0] === '\x01')) {
    clean.fill(0).set([0x76, 0x6f, 0x49, 0x64])
    return clean
  }
  const patches = await within(async (at, length) => chunk.subarray(at, at + length), 4, chunk.length - 4, inBlock)
  for (const { at, bytes } of patches) clean.set(bytes, at)
  return patches.length > 0 ? clean : null
}

const TEXT_CHUNKS = /eXIf|iTXt|tEXt|zTXt/g

/** The metadata of a PNG is before its pixels or at its end, where each part is found by its checksum. */
const inPng: Find = async (read, size) => {
  const patches: Patch[] = []
  const clean = async (at: number, chunk: Uint8Array) => {
    const cleaned = await cleanChunk(chunk)
    if (!cleaned) return
    const bytes = new Uint8Array(cleaned.length + 4)
    bytes.set(cleaned)
    new DataView(bytes.buffer).setUint32(cleaned.length, crc32(cleaned))
    patches.push({ at, bytes })
  }
  let at = 8
  for (; at + 12 <= size;) {
    const head = await read(at, 8)
    const [length, type] = [Math.min(u32(head, 0) ?? 0, size - at), typeOf(head, 4)]
    if (type === 'IDAT') break
    if (type.match(TEXT_CHUNKS)) {
      if (length > MAX_METADATA) throw unseen
      await clean(at + 4, await read(at + 4, length + 4))
    }
    at += length + 12
  }
  const start = Math.max(at, size - BLOCK)
  const tail = await read(start, size - start)
  for (const { index } of [...latin1(tail).matchAll(TEXT_CHUNKS)].slice(0, MAX_LATE_CHUNKS)) {
    const end = index + 4 + (u32(tail, index - 4) ?? Infinity)
    const chunk = tail.subarray(index, end)
    if (end + 4 <= tail.length && u32(tail, end) === crc32(chunk)) await clean(start + index, chunk)
  }
  return patches
}

const inWebp: Find = async (read, size) => {
  const patches: Patch[] = []
  for (let at = 12; at + 8 <= size;) {
    const head = await read(at, 8)
    const length = new DataView(head.buffer, head.byteOffset).getUint32(4, true)
    if (/EXIF|XMP /.test(typeOf(head, 0))) patches.push(...await within(read, at + 8, length, inBlock))
    at += 8 + length + (length & 1)
  }
  return patches
}

const inHeif: Find = async (read, size) => {
  const patches: Patch[] = []
  for (const { type, packed, extents } of await readMetadataItems(read, size)) {
    if (!extents) throw unseen
    const [first, ...others] = extents
    if (!first || extents.some(([at, length]) => at + length > size)) continue
    const [at, length] = first
    if (extents.reduce((sum, each) => sum + each[1], 0) > MAX_METADATA) throw unseen
    // No camera packs or splits these. One that is goes whole, rather than being put together and taken apart again.
    if (packed || others.length > 0) patches.push(...extents.map(each => ({ at: each[0], bytes: new Uint8Array(each[1]) })))
    else patches.push(...await within(read, at, length, type === 'mime' ? inXmp : inExifItem))
  }
  return patches
}

/** Turns a box into free space, which readers pass over. Its type is right before its content, or before a 64 bit size. */
const freed = async (read: ReadAt, { type, start, end }: Box): Promise<Patch> => {
  const at = start - (typeOf(await read(start - 4, 4), 0) === type ? 4 : 12)
  const bytes = new Uint8Array(end - at)
  bytes.set(await read(at, start - at))
  bytes.set([0x66, 0x72, 0x65, 0x65])
  return { at, bytes }
}

/** The boxes that hold a place, and those that hold XMP. */
const placeBoxes = (bytes: Uint8Array, holder: Box): Box[] =>
  children(bytes, holder.start, holder.end).flatMap(box => {
    // The last is Canon's: a camera raw of theirs is built like a video, with a GPS directory in a box of its own.
    if (['\xa9xyz', '@xyz', 'loci', 'XMP_', 'CMT4'].includes(box.type)) return [box]
    if (box.type === 'uuid') return placeBoxes(bytes, { ...box, start: box.start + 16 })
    if (box.type === 'udta' || box.type === 'trak') return placeBoxes(bytes, box)
    if (box.type !== 'meta') return []
    // MP4 puts a version and flags before the first box in it, QuickTime does not.
    const meta = { ...box, start: box.start + (typeOf(bytes, box.start + 4) === 'hdlr' ? 0 : 4) }
    const [keys, items] = [child(bytes, meta, 'keys'), child(bytes, meta, 'ilst')]
    const names = keys ? children(bytes, keys.start + 8, keys.end).map(key => latin1(bytes.subarray(key.start, key.end))) : []
    return items ? children(bytes, items.start, items.end).filter(item =>
      item.type === '\xa9xyz' || /location/i.test(names[(u32(bytes, item.start - 4) ?? 0) - 1] ?? '')) : []
  })

const inMoov: Find = async (read, size) => {
  if (size > MAX_METADATA) throw unseen
  const bytes = await read(0, size)
  const patches: Patch[] = []
  for (const box of placeBoxes(bytes, { type: 'moov', start: 0, end: size })) {
    if (box.type === 'XMP_') patches.push(...await within(read, box.start, box.end - box.start, inXmp))
    else patches.push(await freed(read, box))
  }
  // Canon, Panasonic and Ricoh keep a photo's whole Exif in a box of their own.
  for (const { index } of latin1(bytes).matchAll(/Exif\0\0(?:II\*\0|MM\0\*)/g)) patches.push(...await within(read, index + 6, size - index - 6, inTiff))
  return patches
}

/** The XML in a Sony video. */
const inXmlMeta: Find = async (read, size) => {
  const length = Math.min(size, MAX_METADATA)
  const xml = child(await read(0, length), { type: 'meta', start: 4, end: length }, 'xml ')
  return xml ? within(read, xml.start, xml.end - xml.start, inXmp) : []
}

const inMovie: Find = async (read, size) => {
  // `mpvd` is the video of a motion photo, and `uuid` can be XMP behind an id. The last two are JPEG XL's.
  const finds: Record<string, Find | undefined> = { moov: inMoov, meta: inXmlMeta, mpvd: inMovie, uuid: inXmp, 'xml ': inXmp, Exif: inExifItem }
  const patches: Patch[] = []
  let count = 0
  for await (const box of topBoxes(read, size)) {
    const find = finds[box.type]
    if (find) patches.push(...await within(read, box.start, box.end - box.start, find))
    // A HEIF's list of its parts, which says where in the file each one is.
    if (box.type === 'meta') patches.push(...await inHeif(read, size))
    // Either of those two, packed.
    if (box.type === 'brob') patches.push(await freed(read, box))
    if (++count === MAX_TOP_BOXES) break
  }
  return patches
}

const inFile: Find = async (read, size) => {
  const head = await read(0, SNIFF_BYTES)
  const start = latin1(head)
  const type = sniffInline(head)
  if (type === 'image/jpeg') return inJpeg(read, size)
  if (type === 'image/png') return inPng(read, size)
  if (type === 'image/webp') return inWebp(read, size)
  if (FIRST_BOXES.has(typeOf(head, 4))) return inMovie(read, size)
  // A camera raw is a TIFF, some under a number of their own, but for Fujifilm's, which has a JPEG that says it all.
  if (/^(?:II|MM)/.test(start)) return inTiff(read, size)
  if (start.startsWith('FUJIFILMCCD-RAW ')) return within(read, u32(head, 84) ?? 0, u32(head, 88) ?? 0, inJpeg)
  if (start.startsWith('{')) return inTakeout(read, size)
  // What an editor writes beside a camera raw, and Sony beside a video.
  return /adobe:ns:meta\/|nonRealTimeMeta/.test(start) ? inXmp(read, size) : []
}

/**
 * What to write over a photo or video so that it no longer says where it was taken, `[]` when it does not say: the
 * coordinates and the names of places in its Exif, XMP and IPTC, and the location of an MP4 or MOV, also of one inside a
 * motion photo. The same for what an editor, Sony or Google Takeout writes beside one. Everything else in the file stays,
 * and so does its size. `null` when a part that can say it could not be looked at. Rejects only when `read` does.
 * Positions some action cameras and drones record as a track of a video, and what cameras write in notes of their own,
 * are not found.
 */
export const placePatches = (read: ReadAt, size: number): Promise<Patch[] | null> =>
  within(buffered(read, size), 0, size, inFile).catch((error: unknown) => {
    if (error === unseen) return null
    throw error
  })

/** Writes `patches` over a file's bytes as they pass. */
export const patching = (patches: readonly Patch[]): TransformStream<Uint8Array, Uint8Array> => {
  let at = 0
  return new TransformStream({
    transform: (chunk, controller) => {
      const [start, end] = [at, at + chunk.length]
      at = end
      const here = patches.filter(patch => patch.at < end && patch.at + patch.bytes.length > start)
      if (here.length === 0) return controller.enqueue(chunk)
      const bytes = chunk.slice()
      for (const patch of here) {
        const from = Math.max(patch.at, start)
        bytes.set(patch.bytes.subarray(from - patch.at, end - patch.at), from - start)
      }
      controller.enqueue(bytes)
    },
  })
}
