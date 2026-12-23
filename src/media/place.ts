import type { Box, ReadAt } from './boxes'

import { isVideoContainer, SNIFF_BYTES, sniffInline } from '../domain/sniff'
import { child, children, topBoxes, typeOf, u32 } from './boxes'
import { TYPE_SIZES } from './exif'
import { MAX_META, readMetadataItems } from './heif'

/** Bytes that take the place of a file's own from `at` on. */
export type Patch = { at: number, bytes: Uint8Array<ArrayBuffer> }

type Find = (read: ReadAt, size: number) => Promise<Patch[]>

const BLOCK = 262_144
const MAX_READ = 256 * 1_048_576
const MAX_METADATA = 64 * 1_048_576
const MAX_TEXT = 16 * 1_048_576
const MAX_TAKEOUT = 1_048_576
const MAX_VIDEO_TAGS = 1_048_576
const MAX_TAGS = 512
const MAX_GPS_TAG = 31
const MAX_GPS_VALUE = 4_096
const MAX_TOP_BOXES = 100
const MAX_LATE_CHUNKS = 100
const MAX_STRAY = 4_096
const PIECES = 4_096
const EXIF_HEADER = 'Exif\0\0'
// What a file made of boxes begins with: an MP4, MOV, HEIF or JPEG XL.
const FIRST_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'JXL '])

// The names of places that editors write into XMP.
const NAMES = '(?:photoshop|photomechanic|iptc\\w{0,15}):(?:city|state|provincestate|country\\w{0,10}|sublocation|worldregion|location\\w{0,10})'
  + '|xmpdm:shotlocation'
// A field of XMP, written as an attribute or as an element: one of those, or coordinates in any vocabulary
// (`exif:GPSLatitude`, `drone-dji:GpsLongtitude`, `drone-dji:LRFTargetLat`).
const FIELD = `(?:[\\w-]{1,40}:\\w{0,40}(?:gps|latitude|longt?itude|lrftarget)\\w{0,40}|${NAMES})`
// The last is no XMP but what Sony writes in its videos and beside them.
const XMP_PLACE = new RegExp(`\\b${FIELD}\\s*=\\s*(?:"[^"]*"|'[^']*')|<(${FIELD})(?:\\s[^<>]*)?(?:/>|>[^]{0,2000}?</\\1\\s*>)`
  + '|<group\\s+name="exifgps"\\s*>[^]{0,5000}?</group\\s*>', 'gi')
// The numbers under which IPTC keeps the same names.
const IPTC_PLACES = new Set([26, 27, 90, 92, 95, 100, 101])
// How long each part behind the picture is, in the XMP of a motion photo.
const BEHIND = /\b(?:\w{0,20}Item:Length|\w{1,20}:MicroVideoOffset)(?:\s*=\s*["']|>)(\d{1,15})/g
// The name of a text in a PNG.
const PLACE_NAME = new RegExp(`gps|latitude|longt?itude|${NAMES}`, 'i')
// A record has pictures in it too, in whose bytes three letters are found by chance. In CBOR the `c` in front of a name
// says that it has three.
const NAMED_PLACE = new RegExp(`gps[a-z]{4}|"gps"|cgps|latitude|longt?itude|${NAMES}`, 'i')
// A position as phones write it into a video, "+35.6586+139.7454/".
const ISO_6709 = /[+-]\d{2,6}(?:\.\d{1,12})?[+-]\d{3,7}(?:\.\d{1,12})?(?:[+-]\d{1,6}(?:\.\d{1,12})?)?(?:CRS[\w-]{1,20})?\//g
// An object of a JSON with no other in it. The strings outside of one are found too, since they can have braces. One that
// never ends is taken to the end, or it would be looked for again from every quote in it.
const FLAT_OBJECT = /"(?:[^"\\]|\\[^])*(?:"|\\?$)|\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\}/g
const NAME_OR_VALUE = /("(?:[^"\\]|\\.)*")(\s*:)?|-?\d[\d.eE+-]*/g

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
      const wanted = Math.min(size - start, Math.max(length, BLOCK))
      held = await read(start, wanted)
      if (held.length < wanted) throw unseen
      at = start
      left -= wanted
    }
    return held.subarray(start - at, end - at)
  }
}

/** What `find` finds in the `size` bytes from `start` on, which it reads and writes as a file of its own. */
const within = async (read: ReadAt, start: number, size: number, find: Find): Promise<Patch[]> => {
  const inner: ReadAt = (at, length) => read(start + Math.min(at, size), Math.max(0, Math.min(length, size - at)))
  const patches = (await find(inner, size))
    .filter(({ at }) => at < size)
    .map(({ at, bytes }) => ({ at: start + at, bytes: bytes.subarray(0, size - at) }))
  // Only a crafted file has parts that lead to the same bytes again and again. For the whole of it that could take gigabytes.
  if (patches.reduce((sum, { bytes }) => sum + bytes.length, 0) > size) throw unseen
  return patches
}

type Places = (bytes: Uint8Array) => Array<[at: number, length: number]>

/** Blanks each part that `find` names, with spaces, so XMP stays well formed. With `cut` it sees only the bytes at those places. */
const blanking = (find: Places, cut?: (bytes: Uint8Array) => Uint32Array): Find => async (read, size) => {
  // A size past the end of the file is a broken one.
  if (size > MAX_TEXT && (await read(MAX_TEXT, 1)).length > 0) throw unseen
  const bytes = (await read(0, Math.min(size, MAX_TEXT))).slice()
  const from = cut?.(bytes)
  const found = find(from ? Uint8Array.from(from, at => bytes[at] ?? 0) : bytes)
  for (const [at, length] of found) {
    if (from) for (const each of from.subarray(at, at + length)) bytes[each] = 0x20
    else bytes.fill(0x20, at, at + length)
  }
  return found.length > 0 ? [{ at: 0, bytes }] : []
}

const xmpPlaces: Places = bytes => [...latin1(bytes).matchAll(XMP_PLACE)].map(({ index, 0: field }) => [index, field.length])

const iptcPlaces: Places = bytes => {
  const found: Array<[number, number]> = []
  for (let at = bytes.indexOf(0x1c); at >= 0; at = bytes.indexOf(0x1c, at + 1)) {
    // The length has two bytes, of which the name of a place needs one.
    const [, record, id = 0, high, length = 0] = bytes.subarray(at, at + 5)
    if (record === 2 && high === 0 && IPTC_PLACES.has(id)) found.push([at + 5, length])
  }
  return found
}

const inXmp = blanking(xmpPlaces)
const inIptc = blanking(iptcPlaces)

/** Where the bytes are in a part of a GIF that is cut into pieces, each behind a byte that says how long it is and stays. */
const inPieces = (bytes: Uint8Array): Uint32Array => {
  const from = new Uint32Array(bytes.length)
  let count = 0
  for (let at = 0; at < bytes.length; at += 1 + (bytes[at] ?? 0)) {
    for (let next = at + 1; next <= at + (bytes[at] ?? 0); next++) from[count++] = next
  }
  return from.subarray(0, count)
}

const inIptcPieces = blanking(iptcPlaces, inPieces)

/**
 * ImageMagick takes XMP that is in one part for pieces and drops the first byte of each, so letters are missing here and
 * there and no name can be told any more. All of it goes then. It ends as the tail of such a part does.
 */
const inXmpPieces = blanking(bytes => (latin1(bytes.subarray(-3)) === '\x02\x01\0' ? [[0, bytes.length]] : xmpPlaces(bytes)), inPieces)

/** Content Credentials, a signed record of how a picture was made. No part of it can change, so one that names a place goes whole. */
const inCredentials: Find = async (read, size) => {
  if (size > MAX_METADATA) throw unseen
  return NAMED_PLACE.test(latin1(await read(0, size))) ? [{ at: 0, bytes: new Uint8Array(size) }] : []
}

/** What Google Takeout writes beside a photo and into an album: in each object with a latitude, numbers become zeros and texts spaces. */
const inTakeout: Find = async (read, size) => {
  if (size > MAX_TAKEOUT) return []
  const text = latin1(await read(0, size))
  // A JSON that someone else wrote can have a field of the same name.
  if (!/"(?:photoTakenTime|enrichments)"/.test(text)) return []
  return [...text.matchAll(FLAT_OBJECT)].filter(([object]) => /^\{[^]*"latitude\w*"\s*:/.test(object)).flatMap(({ index, 0: place }) =>
    [...place.matchAll(NAME_OR_VALUE)].filter(([value, , isName]) => !isName && Number(value) !== 0)
      .map(({ index: from, 0: value, 1: string }) => ({
        at: index + from,
        bytes: new TextEncoder().encode(string ? `"${' '.repeat(string.length - 2)}"` : '0'.padEnd(value.length)),
      })))
}

/** The tags of a video that is no MP4, which are at one of its ends. A converter keeps a phone's position there. */
const inTags: Find = async (read, size) => {
  const patches: Patch[] = []
  for (const at of [0, Math.max(0, size - MAX_VIDEO_TAGS)]) {
    for (const { index, 0: position } of latin1(await read(at, MAX_VIDEO_TAGS)).matchAll(ISO_6709)) {
      patches.push({ at: at + index, bytes: new Uint8Array(position.length).fill(0x20) })
    }
  }
  return patches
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
    if (tag === 0xcd41) patches.push(...await within(read, at, length, inCredentials))
    if (tag !== 0x8825) continue
    const gps = await directory(value)
    // Where a camera has no position some leave a pointer that leads elsewhere, and blanking what is there would break the photo.
    if ((gps[0]?.tag ?? Infinity) > MAX_GPS_TAG) continue
    if (gps.length > MAX_GPS_TAG + 1) throw unseen
    // A value of four bytes or fewer is in the directory itself.
    for (const range of [{ at: value, length: 2 + gps.length * 12 }, ...gps.filter(each => each.length > 4 && each.length <= MAX_GPS_VALUE)]) {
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
  if (/^(?:II\*\0|MM\0\*)/.test(latin1(await read(start, 4)))) return within(read, start, size - start, inTiff)
  if (start === 0) return inXmp(read, size)
  // Exif too large for one segment of a JPEG goes on in the next, and its position can be in any part of it.
  if ((await read(start, size - start)).some(byte => byte !== 0)) throw unseen
  return []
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
  const signed: Patch[] = []
  let named = false
  let stray = 0
  for (let at = 2; at + 4 <= size;) {
    const [first, marker = 0, high = 0, low = 0] = await read(at, 4)
    const length = Math.max(2, (high << 8) | low)
    // Every reader passes over bytes that do not belong here.
    if (first !== 0xff || marker === 0xff) {
      if (++stray > MAX_STRAY) throw unseen
      at++
    } else if (marker === 0xda || marker === 0xd9) break
    else if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) at += 2
    else {
      if (marker === 0xe1) {
        patches.push(...await within(read, at + 4, length - 2, inBlock))
        behind.push(...[...latin1(await read(at + 4, length - 2)).matchAll(BEHIND)].map(([, count]) => Number(count)))
      }
      if (marker === 0xed) patches.push(...await within(read, at + 4, length - 2, inIptc))
      if (marker === 0xeb) {
        // Content Credentials, which can go on in the next segment, so all of them go when one names a place.
        named ||= NAMED_PLACE.test(latin1(await read(at + 4, length - 2)))
        signed.push({ at: at + 4, bytes: new Uint8Array(length - 2) })
      }
      if (marker === 0xe2 && latin1(await read(at + 4, 4)) === 'MPF\0') pictures.push(...await picturesOf(read, at + 8))
      at += 2 + length
    }
  }
  if (named) patches.push(...signed)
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
  if ((type === 'caBX' ? NAMED_PLACE.test(latin1(chunk)) : PLACE_NAME.test(keyword)) || /^Raw profile type (?!ic[cm])/.test(keyword) || (keyword === 'XML:com.adobe.xmp' && compressed?.[0] === '\x01')) {
    clean.fill(0).set([0x76, 0x6f, 0x49, 0x64])
    return clean
  }
  const patches = await within(async (at, length) => chunk.subarray(at, at + length), 4, chunk.length - 4, inBlock)
  for (const { at, bytes } of patches) clean.set(bytes, at)
  return patches.length > 0 ? clean : null
}

// The last has Content Credentials.
const TEXT_CHUNKS = /eXIf|iTXt|tEXt|zTXt|caBX/g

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

/**
 * A GIF is a row of parts, each of pieces that end with an empty one. Its XMP is a part of its own, whose name ImageMagick
 * writes in small letters.
 */
const inGif: Find = async (read, size) => {
  const patches: Patch[] = []
  const colours = (flags = 0) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0)
  const behind = async (start: number): Promise<number> => {
    let at = start
    while (at < size) {
      const pieces = await read(at, PIECES)
      let next = 0
      while (next < pieces.length) {
        const length = pieces[next] ?? 0
        if (length === 0) return at + next + 1
        next += 1 + length
      }
      at += next
    }
    return at
  }
  for (let at = 13 + colours((await read(10, 1))[0]); at < size;) {
    const head = await read(at, 14)
    const isPicture = head[0] === 0x2c
    if (!isPicture && head[0] !== 0x21) break
    const end = await behind(at + (isPicture ? 11 + colours(head[9]) : 2))
    const name = latin1(head).toLowerCase()
    if (name === '!\xff\x0bxmp dataxmp') {
      // In one part it has a tail that leads whoever takes it for pieces to its end.
      const isWhole = latin1(head).endsWith('XMP') && latin1(await read(Math.max(0, end - 258), 258)).includes('\x01\xff\xfe')
      patches.push(...await within(read, at + 14, end - at - 14, isWhole ? inXmp : inXmpPieces))
    }
    // ImageMagick's own, for IPTC and for Photoshop's block that holds it too.
    if (name === '!\xff\x0bmgkiptc0000' || name === '!\xff\x0bmgk8bim0000') {
      patches.push(...await within(read, at + 14, end - at - 14, inIptcPieces))
    }
    at = end
  }
  return patches
}

const inWebp: Find = async (read, size) => {
  const patches: Patch[] = []
  for (let at = 12; at + 8 <= size;) {
    const head = await read(at, 8)
    const length = new DataView(head.buffer, head.byteOffset).getUint32(4, true)
    if (/EXIF|XMP /.test(typeOf(head, 0))) patches.push(...await within(read, at + 8, length, inBlock))
    if (typeOf(head, 0) === 'C2PA') patches.push(...await within(read, at + 8, length, inCredentials))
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

/** XMP or Content Credentials, by the id in front of it. */
const inUuid: Find = async (read, size) => (latin1(await read(0, 4)) === '\xd8\xfe\xc3\xd6' ? inCredentials : inXmp)(read, size)

const inMovie: Find = async (read, size) => {
  // `mpvd` is the video of a motion photo. The last three are JPEG XL's.
  const finds: Record<string, Find | undefined> = { moov: inMoov, meta: inXmlMeta, mpvd: inMovie, uuid: inUuid, 'xml ': inXmp, Exif: inExifItem, jumb: inCredentials }
  const patches: Patch[] = []
  let count = 0
  let told = false
  for await (const box of topBoxes(read, size)) {
    const find = finds[box.type]
    if (find) patches.push(...await within(read, box.start, box.end - box.start, find))
    told ||= box.type === 'moov' || box.type === 'meta'
    // A HEIF's list of its parts, which says where in the file each one is.
    if (box.type === 'meta') {
      if (box.end - box.start > MAX_META) throw unseen
      patches.push(...await inHeif(read, size))
    }
    // The metadata of a JPEG XL, packed, and what else the JPEG had that it was made of.
    if (box.type === 'brob' || box.type === 'jbrd') patches.push(await freed(read, box))
    if (++count < MAX_TOP_BOXES) continue
    // A video in so many parts says all about itself in front of them.
    if (!told) throw unseen
    break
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
  if (type === 'image/gif') return inGif(read, size)
  if (FIRST_BOXES.has(typeOf(head, 4))) return inMovie(read, size)
  // A camera raw is a TIFF, some under a number of their own, but for Fujifilm's, which has a JPEG that says it all.
  if (/^(?:II|MM)/.test(start)) return inTiff(read, size)
  if (start.startsWith('FUJIFILMCCD-RAW ')) return within(read, u32(head, 84) ?? 0, u32(head, 88) ?? 0, inJpeg)
  if (start.startsWith('{')) return inTakeout(read, size)
  if (isVideoContainer(head)) return inTags(read, size)
  // What an editor writes beside a camera raw, and Sony beside a video.
  return /^(?:\xef\xbb\xbf)?\s*<[^]*(?:adobe:ns:meta\/|nonRealTimeMeta)/.test(start) ? inXmp(read, size) : []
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
