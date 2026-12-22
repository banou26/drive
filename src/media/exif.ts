export type Exif = {
  /** In ms. With `zone` it is the true instant; without, it is the wall time read as UTC. */
  takenAt?: number
  /** Minutes east of UTC. */
  zone?: number
  orientation?: number
  camera?: string
  place?: [latitude: number, longitude: number]
}

/** How far into a JPEG its EXIF is looked for. */
export const EXIF_BYTES = 131_072

const MAX_CAMERA = 100
const MAX_TEXT = 256
/** Bytes a value of each TIFF type takes. */
export const TYPE_SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }

type Tiff = { bytes: Uint8Array, start: number, end: number, little: boolean }

const u16 = (tiff: Tiff, at: number): number | undefined => {
  const { bytes, start, end, little } = tiff
  const [a, b] = [bytes[start + at], bytes[start + at + 1]]
  if (at < 0 || start + at + 2 > end || a === undefined || b === undefined) return undefined
  return little ? a | (b << 8) : (a << 8) | b
}

const u32 = (tiff: Tiff, at: number): number | undefined => {
  const high = u16(tiff, tiff.little ? at + 2 : at)
  const low = u16(tiff, tiff.little ? at : at + 2)
  return high === undefined || low === undefined ? undefined : high * 0x1_0000 + low
}

type Entry = { type: number, count: number, at: number }

const entries = (tiff: Tiff, ifd: number | undefined): Map<number, Entry> => {
  const found = new Map<number, Entry>()
  const count = ifd === undefined ? undefined : u16(tiff, ifd)
  if (ifd === undefined || count === undefined) return found
  for (let index = 0; index < count; index++) {
    const at = ifd + 2 + index * 12
    const [tag, type, length] = [u16(tiff, at), u16(tiff, at + 2), u32(tiff, at + 4)]
    if (tag === undefined || type === undefined || length === undefined) break
    const size = (TYPE_SIZES[type] ?? 0) * length
    const offset = size <= 4 ? at + 8 : u32(tiff, at + 8)
    if (size > 0 && offset !== undefined) found.set(tag, { type, count: length, at: offset })
  }
  return found
}

const text = (tiff: Tiff, entry: Entry | undefined): string | undefined => {
  if (entry?.type !== 2) return undefined
  const from = tiff.start + entry.at
  const length = Math.min(entry.count, MAX_TEXT)
  if (from + length > tiff.end) return undefined
  const value = String.fromCharCode(...tiff.bytes.subarray(from, from + length)).replace(/\0[\s\S]*$/, '').trim()
  return value || undefined
}

const short = (tiff: Tiff, entry: Entry | undefined) => (entry?.type === 3 ? u16(tiff, entry.at) : undefined)
const long = (tiff: Tiff, entry: Entry | undefined) => (entry?.type === 4 ? u32(tiff, entry.at) : undefined)

const rationals = (tiff: Tiff, entry: Entry | undefined, count: number): number[] | undefined => {
  if (entry?.type !== 5 || entry.count < count) return undefined
  const values: number[] = []
  for (let index = 0; index < count; index++) {
    const [top, bottom] = [u32(tiff, entry.at + index * 8), u32(tiff, entry.at + index * 8 + 4)]
    if (top === undefined || !bottom) return undefined
    values.push(top / bottom)
  }
  return values
}

const wallTime = (value: string | undefined): number | undefined => {
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(value ?? '')
  if (!match) return undefined
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number]
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return undefined
  return Date.UTC(year, month - 1, day, hour, minute, second)
}

const zoneOf = (value: string | undefined): number | undefined => {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(value ?? '')
  if (!match) return undefined
  const minutes = Number(match[2]) * 60 + Number(match[3])
  return minutes > 840 ? undefined : (match[1] === '-' ? -minutes : minutes)
}

const cameraOf = (make: string | undefined, model: string | undefined): string | undefined => {
  const joined = make && model && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model ?? make
  return joined?.slice(0, MAX_CAMERA).trim() || undefined
}

const coordinate = (tiff: Tiff, gps: Map<number, Entry>, refTag: number, valueTag: number, negative: string, max: number) => {
  const parts = rationals(tiff, gps.get(valueTag), 3)
  const ref = text(tiff, gps.get(refTag))
  if (!parts || !ref) return undefined
  const [degrees = 0, minutes = 0, seconds = 0] = parts
  const value = (degrees + minutes / 60 + seconds / 3600) * (ref.toUpperCase() === negative ? -1 : 1)
  return Number.isFinite(value) && Math.abs(value) <= max ? value : undefined
}

const fromTiff = (tiff: Tiff): Exif => {
  const order = u16({ ...tiff, little: true }, 0)
  if (order !== 0x4949 && order !== 0x4d4d) return {}
  const header = { ...tiff, little: order === 0x4949 }
  if (u16(header, 2) !== 42) return {}
  const root = entries(header, u32(header, 4))
  const exif = entries(header, long(header, root.get(0x8769)))
  const gps = entries(header, long(header, root.get(0x8825)))
  const wall = wallTime(text(header, exif.get(0x9003)))
  const zone = wall === undefined ? undefined : zoneOf(text(header, exif.get(0x9011)))
  const orientation = short(header, root.get(0x0112))
  const camera = cameraOf(text(header, root.get(0x010f)), text(header, root.get(0x0110)))
  const latitude = coordinate(header, gps, 1, 2, 'S', 90)
  const longitude = coordinate(header, gps, 3, 4, 'W', 180)
  return {
    ...(wall === undefined ? {} : { takenAt: wall - (zone ?? 0) * 60_000 }),
    ...(zone === undefined ? {} : { zone }),
    ...(orientation !== undefined && orientation >= 1 && orientation <= 8 ? { orientation } : {}),
    ...(camera ? { camera } : {}),
    ...(latitude === undefined || longitude === undefined ? {} : { place: [latitude, longitude] as [number, number] }),
  }
}

/** What a TIFF block (an EXIF payload from its byte order mark) says. Never throws: answers what it could read. */
export const readTiff = (bytes: Uint8Array): Exif => fromTiff({ bytes, start: 0, end: bytes.length, little: false })

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0]

/** What a JPEG's APP1 segment says, from its first bytes. Never throws: answers what it could read. */
export const readExif = (head: Uint8Array): Exif => {
  const bytes = head.subarray(0, EXIF_BYTES)
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return {}
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at] !== 0xff) return {}
    const marker = bytes[at + 1] ?? 0
    if (marker === 0xff) {
      at++
      continue
    }
    if (marker === 0xda || marker === 0xd9) return {}
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2
      continue
    }
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0)
    if (length < 2) return {}
    if (marker === 0xe1 && EXIF_HEADER.every((byte, index) => bytes[at + 4 + index] === byte)) {
      return fromTiff({ bytes, start: at + 10, end: Math.min(bytes.length, at + 2 + length), little: false })
    }
    at += 2 + length
  }
  return {}
}
