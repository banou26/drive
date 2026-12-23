import type { Id, Media } from '../domain/types'
import type { MediaTools } from '../media/tools'
import type { UploadJob } from './job'
import type { PackWriter } from './packs'
import type { Facts } from './plan'
import type { VideoThumbs } from './video-thumbs'

import { blobFile } from './video-thumbs'

/** The hash and media of each upload's file, asked for once when it starts, and the pictures of photos and videos, made one at a time. */
export type FactFinder = {
  /** Starts the asks for a job, or answers the ones already running. Never rejects: what failed is `null`. */
  of: (job: UploadJob, source: Blob) => Promise<Facts>
  /** What was learned for a job, or nothing when it was never started here. */
  known: (id: Id) => Promise<Facts>
  forget: (id: Id) => void
  /** Whether the picture was made, or was not to be. Holds `source` until then, and never rejects. */
  thumbnail: (contentId: Id, source: Blob, kind: Media['kind']) => Promise<boolean>
  /** Stores the pictures of photos asked for until now once they are made, rather than wait for others to store with them. */
  store: () => void
  close: () => void
}

const NOTHING: Facts = { sha256: null, media: null }

export const createFactFinder = (options: { media: MediaTools, packs?: PackWriter, videos?: VideoThumbs, deviceZone: () => number }): FactFinder => {
  const { media, packs } = options
  const running = new Map<Id, { abort: AbortController, known: Promise<Facts> }>()
  let thumbing: Promise<unknown> = Promise.resolve()
  let closed = false

  const forget = (id: Id) => {
    running.get(id)?.abort.abort()
    running.delete(id)
  }

  return {
    of: (job, source) => {
      const existing = running.get(job.id)
      if (existing) return existing.known
      const abort = new AbortController()
      const { zone } = job
      // The job's zone is kept as well as used, or the photo would sit on the day of whichever device shows it.
      const known = Promise.all([
        media.hash(source, abort.signal).catch(() => null),
        media.describe(source, job.modifiedAt, zone ?? options.deviceZone(), abort.signal).catch(() => null),
      ]).then(([sha256, described]) => ({ sha256, media: described && zone !== undefined ? { zone, ...described } : described }))
      running.set(job.id, { abort, known })
      return known
    },
    known: id => running.get(id)?.known ?? Promise.resolve(NOTHING),
    forget,
    thumbnail: async (contentId, source, kind) => {
      if (kind === 'video') {
        await options.videos?.make(contentId, blobFile(source))
        return true
      }
      if (!packs) return true
      const making = thumbing.then(async () => {
        const made = closed ? null : await media.thumb(source).catch(() => null)
        if (made && !closed) packs.add(contentId, made.bytes, made.tint)
        return made !== null
      })
      thumbing = making
      return making
    },
    store: () => {
      thumbing = thumbing.then(() => packs?.flush())
    },
    close: () => {
      closed = true
      for (const id of [...running.keys()]) forget(id)
    },
  }
}
