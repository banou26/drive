import type { Health } from '../backends/open'
import type { ByteSource } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id, PackSlice } from '../domain/types'
import type { Parts } from './purge'
import type { Schedule } from './reconcile'

import { openContent } from '../backends/open'
import { concat, readAll } from '../crypto/bytes'
import { FKN_BACKEND, PACK_MIME } from '../domain/types'
import { platformError } from '../platform/port'
import { placeOfPack, targetsOf } from './policy'

/** Gathers small pictures and stores them as packs: one stored object and one commit for many pictures. */
export type PackWriter = {
  add: (contentId: Id, bytes: Uint8Array, tint: string) => void
  /** Stores what is buffered now. Resolves once it is committed, or kept for the next flush when the store failed. */
  flush: () => Promise<void>
  close: () => void
}

export type PackReader = { read: (slice: PackSlice, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>> }

type Picture = { contentId: Id, bytes: Uint8Array, tint: string }

const MIB = 1_048_576
const KEEP = 16 * MIB

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

const join = (pictures: readonly Picture[]) => {
  const bytes = new Uint8Array(pictures.reduce((sum, picture) => sum + picture.bytes.length, 0))
  const offsets: number[] = []
  let at = 0
  for (const picture of pictures) {
    offsets.push(at)
    bytes.set(picture.bytes, at)
    at += picture.bytes.length
  }
  return { bytes, offsets }
}

const sizeOf = (pictures: readonly Picture[]) => pictures.reduce((sum, picture) => sum + picture.bytes.length, 0)

/**
 * Flushes when the buffer reaches `limit` bytes or `idleMs` after the last add. Nothing is journaled: a picture lost
 * with the tab is made again by the backfill. A failed store keeps the newest 16 MiB of pictures for the next flush.
 */
export const createPackWriter = (options: {
  parts: Parts
  schedule?: Schedule
  limit?: number
  idleMs?: number
  newId?: () => Id
}): PackWriter => {
  const { parts } = options
  const { library } = parts
  const schedule = options.schedule ?? timeout
  const limit = options.limit ?? 4 * MIB
  const idleMs = options.idleMs ?? 5_000
  const newId = options.newId ?? (() => crypto.randomUUID())
  let buffer: Picture[] = []
  let timer: (() => void) | null = null
  let running: Promise<void> = Promise.resolve()
  let closed = false

  const store = async (pictures: Picture[]) => {
    const view = library.view()
    const backend = parts.backends().get(targetsOf(view)[0] ?? FKN_BACKEND)
    if (!backend) throw platformError('not-found', 'The default storage is not available here.')
    const id = newId()
    const { bytes, offsets } = join(pictures)
    const stored = await backend.put(new Blob([bytes]), { place: placeOfPack(id) })
    const latest = library.view()
    const seen = new Set<Id>()
    const drafts: Draft[] = pictures.flatMap((picture, index): Draft[] => {
      const content = latest.contents.get(picture.contentId)
      if (!content || content.thumbs || seen.has(picture.contentId)) return []
      seen.add(picture.contentId)
      const grid = { pack: id, offset: offsets[index] ?? 0, length: picture.bytes.length }
      return [{ e: 'content', id: picture.contentId, g: 'thumbs', v: { grid, tint: picture.tint } }]
    })
    if (drafts.length === 0 || closed) {
      await backend.remove(stored.replica).catch(() => {})
      return
    }
    const { backendId, ...replica } = stored.replica
    await library.commit([
      { e: 'content', id, g: 'blob', v: { size: bytes.length, mime: PACK_MIME, key: stored.key } },
      { e: 'content', id, g: 'replica', k: backendId, v: replica },
      ...drafts,
    ])
  }

  const flushNow = async () => {
    timer?.()
    timer = null
    const pictures = buffer
    buffer = []
    if (pictures.length === 0 || closed) return
    try {
      await store(pictures)
    } catch {
      const kept = [...pictures, ...buffer]
      while (sizeOf(kept) > KEEP) kept.shift()
      buffer = kept
    }
  }

  const flush = () => {
    running = running.then(flushNow)
    return running
  }

  return {
    add: (contentId, bytes, tint) => {
      if (closed) return
      buffer.push({ contentId, bytes, tint })
      timer?.()
      timer = null
      if (sizeOf(buffer) >= limit) void flush()
      else timer = schedule(() => void flush(), idleMs)
    },
    flush,
    close: () => {
      closed = true
      timer?.()
      timer = null
      buffer = []
    },
  }
}

/** The last `max` things asked for, each loaded once. One that failed is loaded again. */
const createRecent = <T>(max: number) => {
  const kept = new Map<string, Promise<T>>()
  return {
    get: (key: string, load: () => Promise<T>): Promise<T> => {
      const loading = kept.get(key) ?? load()
      kept.delete(key)
      kept.set(key, loading)
      loading.catch(() => {
        if (kept.get(key) === loading) kept.delete(key)
      })
      for (const oldest of kept.keys()) {
        if (kept.size <= max) break
        kept.delete(oldest)
      }
      return loading
    },
    forget: (key: string) => void kept.delete(key),
  }
}

/** Reads slices of packs, loading each MiB of a pack once, the least that a storage can open, and keeping the last `max` of them. */
export const createPackReader = (options: { parts: Parts, health?: Health, max?: number }): PackReader => {
  const { parts } = options
  const max = options.max ?? 48
  const opened = createRecent<ByteSource>(max)
  const pieces = createRecent<Uint8Array>(max)

  const open = async (id: Id) => {
    const content = parts.library.view().contents.get(id)
    if (!content) throw platformError('not-found', 'This picture is gone.')
    return openContent(parts.backends(), content, undefined, options.health)
  }

  const pieceOf = (pack: Id, start: number) => pieces.get(`${pack} ${start}`, async () => {
    const source = await opened.get(pack, () => open(pack))
    if (start >= source.size) return new Uint8Array()
    try {
      return await readAll(source.read(start, Math.min(source.size, start + MIB)))
    } catch (error) {
      // Opened again, it may be read from another copy.
      opened.forget(pack)
      throw error
    }
  })

  return {
    read: async ({ pack, offset, length }, signal) => {
      signal?.throwIfAborted()
      const first = offset - offset % MIB
      const starts = Array.from({ length: Math.ceil((offset + length - first) / MIB) }, (_, index) => first + index * MIB)
      const loading = Promise.all(starts.map(async start => {
        const piece = await pieceOf(pack, start)
        return piece.subarray(Math.max(0, offset - start), offset + length - start)
      }))
      const bytes = concat(await (signal
        ? Promise.race([loading, new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })])
        : loading))
      if (bytes.length !== length) throw platformError('invalid', 'This picture lies outside its pack.')
      return bytes
    },
  }
}
