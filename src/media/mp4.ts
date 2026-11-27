import type { Box, ReadAt } from './boxes'

import { child, children, readTopBox, typeOf, u32, u64 } from './boxes'

export type Movie = { takenAt?: number, durationMs?: number, width: number, height: number }

const MAX_MOOV = 64 * 1_048_576
// Seconds from 1904-01-01, where ISO BMFF counts from, to 1970-01-01.
const EPOCH_1904 = 2_082_844_800

const i32 = (bytes: Uint8Array, at: number) =>
  at + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getInt32(at) : undefined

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
  const moov = await readTopBox(read, size, 'moov', MAX_MOOV)
  return moov && fromMoov(moov)
}
