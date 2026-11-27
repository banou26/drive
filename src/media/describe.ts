import type { Media } from '../domain/types'
import type { Exif } from './exif'

import { kindOf } from '../domain/sniff'
import { EXIF_BYTES, readExif } from './exif'
import { readHeifExif, readHeifSize } from './heif'
import { readMovie } from './mp4'

/** A picture's size as displayed, after its own rotation, or `null` when it cannot be decoded. */
export type Decode = (file: Blob) => Promise<{ width: number, height: number } | null>

const MINUTE = 60_000

// Any time a `Date` can hold: a scan of an old print carries a capture date before 1970.
const isTime = (value: number | undefined): value is number => Number.isSafeInteger(value) && Math.abs(value as number) <= 8.64e15
const isSize = (value: number) => (Number.isSafeInteger(value) && value >= 0 ? value : 0)

const bytesOf = async (file: Blob, start: number, end: number) => new Uint8Array(await file.slice(start, end).arrayBuffer())

const isIsoBmff = (head: Uint8Array) => String.fromCharCode(...head.subarray(4, 8)) === 'ftyp'

type Size = { width: number, height: number } | null

const picture = (exif: Exif, size: Size, fallback: number, deviceZone: number): Media => {
  const taken = exif.takenAt === undefined ? undefined : exif.takenAt - (exif.zone === undefined ? deviceZone * MINUTE : 0)
  return {
    kind: 'image',
    takenAt: isTime(taken) ? taken : fallback,
    ...(exif.zone === undefined || !isTime(taken) ? {} : { zone: exif.zone }),
    width: isSize(size?.width ?? 0),
    height: isSize(size?.height ?? 0),
    ...(exif.camera ? { camera: exif.camera } : {}),
    ...(exif.place ? { place: exif.place } : {}),
  }
}

/**
 * What a photo or video says about itself, `null` for anything else. A capture time without a zone is taken as the
 * wall time in `deviceZone` (minutes east of UTC); with no capture time it is `modifiedAt`.
 */
export const describe = async (file: Blob, modifiedAt: number, deviceZone: number, decode: Decode): Promise<Media | null> => {
  const head = await bytesOf(file, 0, EXIF_BYTES)
  const { kind } = kindOf('', file.size, head)
  const fallback = isTime(modifiedAt) ? modifiedAt : 0
  const read = (offset: number, length: number) => bytesOf(file, offset, offset + length)
  if (kind === 'image') return picture(readExif(head), await decode(file).catch(() => null), fallback, deviceZone)
  if (kind === 'heif') return picture(await readHeifExif(read, file.size), await readHeifSize(read, file.size), fallback, deviceZone)
  if (kind !== 'video') return null
  const movie = isIsoBmff(head) ? await readMovie(read, file.size).catch(() => null) : null
  if (!movie) return { kind: 'video', takenAt: fallback, width: 0, height: 0 }
  return {
    kind: 'video',
    takenAt: isTime(movie.takenAt) && movie.takenAt > 0 ? movie.takenAt : fallback,
    width: isSize(movie.width),
    height: isSize(movie.height),
    ...(movie.durationMs === undefined ? {} : { durationMs: movie.durationMs }),
  }
}
