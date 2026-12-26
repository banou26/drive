import type { Backend, Stored } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id, PackSlice } from '../domain/types'
import type { MediaTools } from '../media/tools'
import type { Parts } from './purge'

import { FKN_BACKEND, PACK_MIME } from '../domain/types'
import { errorCode } from '../platform/port'
import { placeOfPack, targetsOf } from './policy'

/** A video read by range. */
export type VideoFile = { size: number, read: (offset: number, length: number) => Promise<ArrayBuffer> }

/** One picture of a video, taken `at` ms from its start. */
export type VideoFrame = { at: number, blob: Blob }

/** What a decoder went by and made: the duration in whole ms, `null` when nothing said it, the ms between two previews, and the pictures. */
export type DecodedFrames = { durationMs: number | null, every: number, frames: VideoFrame[] }

/**
 * Pictures of a video in time order, each at most `width` px wide: one about every `frameEvery(duration)` ms from its
 * start and at most `MAX_SEEK_FRAMES` of them. The duration is `options.durationMs` when given, else the file's own.
 * Gives what it could make, possibly no picture, and rejects when the file cannot be opened or `signal` is aborted.
 */
export type VideoFrames = (file: VideoFile, options: { durationMs?: number, width: number, signal: AbortSignal }) => Promise<DecodedFrames>

/** Makes a video's poster and seek previews into a pack of their own, one video at a time. */
export type VideoThumbs = {
  /** Resolves once the video is done or skipped. Never rejects. A content is tried once per session. */
  make: (contentId: Id, file: VideoFile) => Promise<void>
  close: () => void
}

export const MAX_SEEK_FRAMES = 120
const MIN_EVERY = 2_000
const UNKNOWN_EVERY = 10_000
const FRAME_WIDTH = 480
const SEEK_EDGE = 160
const SEEK_QUALITY = 0.6
const RETRY_MS = 30_000
const RETRIES = 10

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** The ms between two seek previews of a video `durationMs` long, 10 s when that is not known. */
export const frameEvery = (durationMs: number | null | undefined): number =>
  durationMs ? Math.max(MIN_EVERY, Math.ceil(durationMs / MAX_SEEK_FRAMES)) : UNKNOWN_EVERY

export const blobFile = (blob: Blob): VideoFile => ({ size: blob.size, read: (offset, length) => blob.slice(offset, offset + length).arrayBuffer() })

const nearest = <T extends { at: number }>(list: readonly T[], at: number): T =>
  list.reduce((best, each) => (Math.abs(each.at - at) < Math.abs(best.at - at) ? each : best))

export const createVideoThumbs = (options: {
  parts: Parts
  media: MediaTools
  frames: VideoFrames
  newId?: () => Id
  sleep?: (ms: number) => Promise<void>
}): VideoThumbs => {
  const { parts, media } = options
  const { library } = parts
  const newId = options.newId ?? (() => crypto.randomUUID())
  const abort = new AbortController()
  const { signal } = abort
  const tried = new Set<Id>()
  let running = Promise.resolve()

  /** Waits out a storage that is away for some minutes, as nothing makes the pictures of a large video a second time. */
  const store = async (backend: Backend, id: Id, bytes: Blob): Promise<Stored> => {
    for (let failures = 0; ;) {
      try {
        return await backend.put(bytes, { place: placeOfPack(id), signal })
      } catch (error) {
        if (signal.aborted || errorCode(error) !== 'unavailable' || ++failures > RETRIES) throw error
        await (options.sleep ?? sleep)(RETRY_MS)
      }
    }
  }

  const run = async (contentId: Id, file: VideoFile) => {
    const content = library.view().contents.get(contentId)
    if (!content || content.thumbs) return
    const known = content.media?.durationMs
    const { durationMs, every, frames } = await options.frames(file, { ...(known === undefined ? {} : { durationMs: known }), width: FRAME_WIDTH, signal })
    const last = frames.at(-1)
    if (!last) return
    const poster = await media.thumb(nearest(frames, (durationMs ?? last.at) / 10).blob, signal)
    if (!poster) return
    const shrunk: { at: number, bytes: Uint8Array<ArrayBuffer> }[] = []
    for (const frame of frames) {
      const bytes = await media.shrink(frame.blob, SEEK_EDGE, SEEK_QUALITY, signal)
      if (bytes) shrunk.push({ at: frame.at, bytes })
    }
    signal.throwIfAborted()
    const id = newId()
    const slices: { at: number, slice: PackSlice }[] = []
    let offset = poster.bytes.length
    for (const { at, bytes } of shrunk) {
      slices.push({ at, slice: { pack: id, offset, length: bytes.length } })
      offset += bytes.length
    }
    const count = Math.min(MAX_SEEK_FRAMES, durationMs ? Math.ceil(durationMs / every) : Math.floor(last.at / every) + 1)
    const seek = slices.length > 0
      ? { every, frames: Array.from({ length: count }, (_, index) => nearest(slices, index * every).slice) }
      : undefined
    const backend = parts.backends().get(targetsOf(library.view())[0] ?? FKN_BACKEND)
    if (!backend) return
    const bytes = new Blob([poster.bytes, ...shrunk.map(each => each.bytes)])
    const stored = await store(backend, id, bytes)
    const latest = library.view().contents.get(contentId)
    if (signal.aborted || !latest || latest.thumbs) {
      await backend.remove(stored.replica).catch(() => {})
      return
    }
    const { backendId, ...replica } = stored.replica
    const timed: Draft[] = latest.media && latest.media.durationMs === undefined && durationMs !== null
      ? [{ e: 'content', id: contentId, g: 'media', v: { ...latest.media, durationMs } }]
      : []
    await library.commit([
      { e: 'content', id, g: 'blob', v: { size: bytes.size, mime: PACK_MIME, key: stored.key } },
      { e: 'content', id, g: 'replica', k: backendId, v: replica },
      ...timed,
      { e: 'content', id: contentId, g: 'thumbs', v: { grid: { pack: id, offset: 0, length: poster.bytes.length }, tint: poster.tint, ...(seek ? { seek } : {}) } },
    ])
  }

  return {
    make: (contentId, file) => {
      if (signal.aborted || tried.has(contentId)) return Promise.resolve()
      tried.add(contentId)
      running = running.then(() => (signal.aborted ? undefined : run(contentId, file))).catch(() => {})
      return running
    },
    close: () => abort.abort(),
  }
}
