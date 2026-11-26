export type Movie = { takenAt?: number, durationMs?: number, width: number, height: number }

export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>

const MAX_MOOV = 64 * 1_048_576
const MAX_BOXES = 10_000
// Seconds from 1904-01-01, where ISO BMFF counts from, to 1970-01-01.
const EPOCH_1904 = 2_082_844_800

type Box = { type: string, start: number, end: number }

const u32 = (bytes: Uint8Array, at: number) =>
  at + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(at) : undefined

const u64 = (bytes: Uint8Array, at: number) => {
  const high = u32(bytes, at)
  const low = u32(bytes, at + 4)
  return high === undefined || low === undefined ? undefined : high * 0x1_0000_0000 + low
}

const i32 = (bytes: Uint8Array, at: number) =>
  at + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getInt32(at) : undefined

const typeOf = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))

/** The box whose header starts at `at` in a buffer that ends at `limit`, `null` when the header does not fit or lies. */
const boxAt = (header: Uint8Array, at: number, limit: number): Box | null => {
  const size32 = u32(header, 0)
  if (size32 === undefined || header.length < 8) return null
  const size = size32 === 1 ? u64(header, 8) : size32 === 0 ? limit - at : size32
  const headerSize = size32 === 1 ? 16 : 8
  if (size === undefined || size < headerSize || at + size > limit) return null
  return { type: typeOf(header, 4), start: at + headerSize, end: at + size }
}

const children = (bytes: Uint8Array, start: number, end: number): Box[] => {
  const boxes: Box[] = []
  for (let at = start; at + 8 <= end && boxes.length < MAX_BOXES;) {
    const box = boxAt(bytes.subarray(at, at + 16), at, end)
    if (!box) break
    boxes.push(box)
    at = box.end
  }
  return boxes
}

const child = (bytes: Uint8Array, box: Box | undefined, type: string) =>
  box && children(bytes, box.start, box.end).find(each => each.type === type)

const header = (bytes: Uint8Array, box: Box) => {
  const version = bytes[box.start]
  const body = bytes.subarray(box.start + 4, box.end)
  return { version, body }
}

const isVideoTrack = (bytes: Uint8Array, trak: Box) => {
  const hdlr = child(bytes, child(bytes, trak, 'mdia'), 'hdlr')
  return !!hdlr && typeOf(bytes, hdlr.start + 8) === 'vide'
}

const trackSize = (bytes: Uint8Array, tkhd: Box): { width: number, height: number } => {
  const { version, body } = header(bytes, tkhd)
  const matrix = version === 1 ? 48 : 36
  const [a, b, c, d] = [i32(body, matrix), i32(body, matrix + 4), i32(body, matrix + 12), i32(body, matrix + 16)]
  const width = Math.round((u32(body, matrix + 36) ?? 0) / 0x1_0000)
  const height = Math.round((u32(body, matrix + 40) ?? 0) / 0x1_0000)
  const quarter = a === 0 && d === 0 && !!b && !!c
  return quarter ? { width: height, height: width } : { width, height }
}

const fromMoov = (bytes: Uint8Array): Movie => {
  const top = children(bytes, 0, bytes.length)
  const mvhd = top.find(box => box.type === 'mvhd')
  const trak = top.find(box => box.type === 'trak' && isVideoTrack(bytes, box))
  const tkhd = trak && child(bytes, trak, 'tkhd')
  const movie: Movie = tkhd ? trackSize(bytes, tkhd) : { width: 0, height: 0 }
  if (!mvhd) return movie
  const { version, body } = header(bytes, mvhd)
  const long = version === 1
  const created = long ? u64(body, 0) : u32(body, 0)
  const timescale = u32(body, long ? 16 : 8)
  const duration = long ? u64(body, 20) : u32(body, 12)
  const takenAt = created === undefined || created <= EPOCH_1904 ? undefined : (created - EPOCH_1904) * 1000
  const durationMs = timescale && duration !== undefined ? Math.round(duration * 1000 / timescale) : undefined
  return {
    ...movie,
    ...(takenAt === undefined || !Number.isSafeInteger(takenAt) ? {} : { takenAt }),
    ...(durationMs === undefined || !Number.isSafeInteger(durationMs) ? {} : { durationMs }),
  }
}

/** What an ISO BMFF file's `moov` says, wherever it sits. Reads the top level box headers and `moov` alone. `null` without one. */
export const readMovie = async (read: ReadAt, size: number): Promise<Movie | null> => {
  for (let at = 0, count = 0; at + 8 <= size && count < MAX_BOXES; count++) {
    const box = boxAt(await read(at, Math.min(16, size - at)), at, size)
    if (!box) return null
    if (box.type === 'moov') return box.end - box.start > MAX_MOOV ? null : fromMoov(await read(box.start, box.end - box.start))
    at = box.end
  }
  return null
}
