import type { Health } from '../backends/open'
import type { Content, Id, LibraryView } from '../domain/types'
import type { Locks } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { PackWriter } from './packs'
import type { Parts } from './purge'
import type { VideoThumbs } from './video-thumbs'

import { openContent } from '../backends/open'
import { isPack } from '../domain/photos'
import { isFile } from '../domain/types'
import { liveContents } from './policy'

/** Gives media and pictures to the photos stored before they had any. Its work is derived from the view alone. */
export type Backfill = {
  /** Starts a pass, or one more after the running one. */
  kick: () => void
  /** Resolves once no pass is running. */
  idle: () => Promise<void>
  close: () => void
}

const MAX_UNDESCRIBED = 64 * 1_048_576
const MAX_VIDEO = 200 * 1_048_576
// Browsers disagree on a HEIC file's declared type, and some give none, so its name stands in.
const HEIF_NAME = /\.hei[cf]$/i

type Named = { modifiedAt: number, heif: boolean }

const named = new WeakMap<LibraryView, Map<Id, Named>>()

const namedOf = (view: LibraryView, contentId: Id): Named | undefined => {
  let files = named.get(view)
  if (!files) {
    files = new Map()
    for (const node of view.nodes.values()) {
      if (!isFile(node)) continue
      const seen = files.get(node.contentId)
      files.set(node.contentId, { modifiedAt: seen?.modifiedAt ?? node.modifiedAt, heif: !!seen?.heif || HEIF_NAME.test(node.name) })
    }
    named.set(view, files)
  }
  return files.get(contentId)
}

const wanted = (view: LibraryView, content: Content, videos: boolean) =>
  !isPack(content) && (content.media
    ? !content.thumbs && (content.media.kind === 'image' || (videos && content.size <= MAX_VIDEO))
    : (content.mime.startsWith('image/') || !!namedOf(view, content.id)?.heif) && content.size <= MAX_UNDESCRIBED)

/**
 * One content at a time, under a lock so one context of the library does it: a live photo with no pictures gets them,
 * and an image stored with no media (at most 64 MiB), or a file named `.heic` or `.heif`, gets its media first. A live
 * video of at most 200 MiB with no pictures gets them from ranged reads when `videos` is given. A content that fails is
 * not tried again in this session, nor one already handed to the pack writer, and one that `skip` names not at all.
 */
export const createBackfill = (options: {
  parts: Parts
  media: MediaTools
  packs: PackWriter
  videos?: VideoThumbs
  skip?: (contentId: Id) => boolean
  locks?: Locks
  health?: Health
  deviceZone?: () => number
}): Backfill => {
  const { parts, media, packs } = options
  const { library } = parts
  const deviceZone = options.deviceZone ?? (() => -new Date().getTimezoneOffset())
  const tried = new Set<Id>()
  let current: Promise<void> | null = null
  let again = false
  let closed = false
  const abort = new AbortController()

  const fill = async (content: Content) => {
    const source = await openContent(parts.backends(), content, abort.signal, options.health)
    if (content.media?.kind === 'video') {
      const read = (offset: number, length: number) => new Response(source.read(offset, Math.min(source.size, offset + length), abort.signal)).arrayBuffer()
      return options.videos?.make(content.id, { size: source.size, read })
    }
    const file = await new Response(source.read(0, source.size, abort.signal)).blob()
    let described = content.media
    if (!described) {
      described = await media.describe(file, namedOf(library.view(), content.id)?.modifiedAt ?? 0, deviceZone(), abort.signal) ?? undefined
      if (!described || closed) return
      await library.commit([{ e: 'content', id: content.id, g: 'media', v: described }])
    }
    if (described.kind !== 'image') return
    const made = await media.thumb(file, abort.signal)
    if (made && !closed) packs.add(content.id, made.bytes, made.tint)
  }

  const work = async () => {
    for (;;) {
      if (closed || library.status() !== 'ready') return
      const view = library.view()
      const next = liveContents(view).find(content => !tried.has(content.id) && !options.skip?.(content.id) && wanted(view, content, !!options.videos))
      if (!next) return
      tried.add(next.id)
      await fill(next).catch(() => {})
    }
  }

  const run = async () => {
    const id = library.libraryId()
    if (id === null) return
    if (options.locks) await options.locks.tryRun(`drive:backfill:${id}`, work)
    else await work()
  }

  const start = () => {
    if (closed) return
    if (current) {
      again = true
      return
    }
    current = run().catch(() => {}).finally(() => {
      current = null
      if (!again) return
      again = false
      start()
    })
  }

  return {
    kick: start,
    idle: async () => {
      while (current) await current
    },
    close: () => {
      closed = true
      abort.abort()
    },
  }
}
