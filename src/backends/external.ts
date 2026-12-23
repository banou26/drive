import type { Readable } from '../crypto/dkc1'
import type { BackendEntry, Replica } from '../domain/types'
import type { PlatformErrorCode } from '../platform/port'
import type { Backend, Place } from './port'
import type { RawError, RawStore } from './raw'

import { readAll } from '../crypto/bytes'
import { decrypt, encrypt, newKey } from '../crypto/dkc1'
import { createSha256 } from '../crypto/sha256'
import { crawlLocatorOf } from '../domain/crawl'
import { folded } from '../domain/name'
import { errorCode, platformError } from '../platform/port'
import { placePath, tagOf, taggedPath, untagged } from './place'

const OBJECTS = 'objects'

const CODES: Record<RawError['code'], PlatformErrorCode> = {
  denied: 'denied',
  'not-found': 'not-found',
  exists: 'invalid',
  blocked: 'unavailable',
  unavailable: 'unavailable',
  'too-large': 'too-large',
}

const translate = (error: unknown): unknown => {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'too-large') return platformError('too-large', 'This storage takes a file sent as a stream only up to 256 MiB.')
  if (typeof code === 'string' && Object.hasOwn(CODES, code)) return platformError(CODES[code as RawError['code']], message)
  if (errorCode(error) || (error as { name?: unknown } | null)?.name === 'AbortError') return error
  return platformError('unavailable', message)
}

const guard = <T>(promise: Promise<T>): Promise<T> =>
  promise.catch((error: unknown) => {
    throw translate(error)
  })

const guardStream = (stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
  const reader = stream.getReader()
  return new ReadableStream({
    pull: async controller => {
      const next = await guard(reader.read())
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

const clamp = (at: number, size: number) => (at < 0 ? Math.max(0, size + at) : Math.min(size, at))

/** Bytes `start` to `end` of a stored object as the `Readable` DKC1 opens, each slice read as one ranged read. */
const rawReadable = (raw: RawStore, locator: string, start: number, end: number, signal?: AbortSignal): Readable => ({
  size: end - start,
  stream: () => raw.read(locator, start, end, signal),
  arrayBuffer: async () => (await readAll(raw.read(locator, start, end, signal))).buffer,
  slice: (from = 0, to = end - start) => {
    const first = clamp(from, end - start)
    return rawReadable(raw, locator, start + first, start + Math.max(first, clamp(to, end - start)), signal)
  },
})

const randomName = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

/**
 * A backend over storage the person added. Encrypted, it keeps DKC1 objects at `objects/<its id>-<random>`, lists only
 * those for collection, because another library may keep its own in the same folder, and checks every chunk it reads.
 * Readable, it keeps each file at its path in the tree, or at a tagged path when that is taken, and never lists
 * anything for collection, because the folder may hold the person's other files. `writing` holds the names that are
 * being written to right now: the storage does not show a file before that, and most take a second one of that name for a
 * newer version.
 */
export const createExternalBackend = (
  entry: BackendEntry, raw: RawStore, { chunkSize, writing = new Set() }: { chunkSize?: number, writing?: Set<string> } = {},
): Backend => {
  const stored = (locator: string, storedSize: number, encrypted: boolean): Replica =>
    ({ backendId: entry.id, locator, encrypted, storedSize })
  const hashOf = async (locator: string, size: number) => {
    const hash = createSha256()
    await raw.read(locator, 0, size).pipeTo(new WritableStream({ write: chunk => hash.update(chunk) }))
    return hash.digest()
  }
  // Only its path and size tell a readable copy, and another file may be there by now. A folder on this device can be
  // another one than that of the device which made the copy, with files of its own, so there the bytes have to be the same.
  const isThere = async ({ locator, storedSize }: Replica, sha256?: string) =>
    await guard(raw.size(locator)) === storedSize
      && (entry.kind !== 'local' || !sha256 || await guard(hashOf(locator, storedSize)) === sha256)
  const remove = async (replica: Replica, sha256?: string) => {
    const { locator, storedSize, encrypted } = replica
    if (encrypted) return guard(raw.remove(locator))
    // A path from the root is that of a file the person had there before Drive, which goes to the service's trash.
    if (raw.removeFile) return guard(raw.removeFile(locator, storedSize, !locator.startsWith('/')))
    if (await isThere(replica, sha256)) await guard(raw.remove(locator))
    // The disk may be out, too.
    else if (entry.kind === 'local') throw platformError('not-found', 'This copy is not in the folder chosen here.')
  }

  const openReadable = async ({ locator, storedSize }: Replica, signal?: AbortSignal) => {
    // A folder on this device can be another one than that of the device which made the copy, with files of its own.
    if (entry.kind === 'local' && await guard(raw.size(locator)) !== storedSize) throw platformError('not-found', 'This copy is not in the folder chosen here.')
    return { size: storedSize, read: (start: number, end: number, readSignal?: AbortSignal) => guardStream(raw.read(locator, start, end, readSignal ?? signal)) }
  }

  const beside = (path: string, tag = tagOf(randomName())) => taggedPath(path, tag)

  const toRawPath = (path: string) => crawlLocatorOf(entry, path)
  const { moveFolder } = raw

  /** Runs `store` once nothing else is written to that name, by the names that `put` goes by. */
  const claimed = async (to: string, store: () => Promise<void>) => {
    const own = entry.kind === 'site' && entry.folder ? `${entry.folder}/` : ''
    const name = folded(to.startsWith(own) ? to.slice(own.length) : `/${to}`)
    if (writing.has(name)) throw platformError('invalid', `${to} is being written to.`)
    writing.add(name)
    await store().finally(() => writing.delete(name))
  }

  /** Where names ignore case, one that changes in case alone is still taken, by itself, so it goes by another name. */
  const renamed = (from: string, to: string, move: (from: string, to: string) => Promise<void>) => claimed(to, async () => {
    const between = folded(from) === folded(to) ? beside(from) : null
    if (between) await guard(move(toRawPath(from), toRawPath(between)))
    await guard(move(toRawPath(between ?? from), toRawPath(to))).catch(async (error: unknown) => {
      if (between) await move(toRawPath(between), toRawPath(from)).catch(() => {})
      throw error
    })
  })

  const crawl: NonNullable<Backend['crawl']> = {
    list: (folder = '') => guard(raw.list(toRawPath(folder))),
    open: async (path, signal) => {
      const locator = toRawPath(path)
      // Not the size it was listed with, or a file that has grown since is read without its end.
      const size = await guard(raw.size(locator))
      if (size === null) throw platformError('not-found', 'This file is gone.')
      return { size, read: (start, end, readSignal) => guardStream(raw.read(locator, start, end, readSignal ?? signal)) }
    },
    ...(entry.kind === 'local' ? { hash: (path, size) => guard(hashOf(toRawPath(path), size)) } : {}),
    move: (from, to, size) => renamed(from, to, (at, next) => raw.move(at, next, size)),
    ...(moveFolder ? { moveFolder: (from, to) => renamed(from, to, moveFolder) } : {}),
    copy: (from, to) => claimed(to, () => guard(raw.copy(toRawPath(from), toRawPath(to), { createOnly: true }))),
    remove: async (path, size) => {
      const locator = toRawPath(path)
      if (await guard(raw.size(locator)) !== size) throw platformError('not-found', 'This file is gone.')
      await guard(raw.removeFile ? raw.removeFile(locator, size, false) : raw.remove(locator))
    },
  }

  const replaced = () => platformError('not-found', 'Another file has taken the place of this copy.')

  if (entry.encrypted) {
    const own = `${OBJECTS}/${entry.id}-`
    const put: Backend['put'] = async (data, { key = newKey(), signal, onProgress } = {}) => {
      const locator = `${own}${randomName()}`
      const sealed = encrypt(data, key, { chunkSize, signal })
      const progress = (loaded: number) => onProgress?.(Math.min(data.size, Math.floor(loaded * data.size / sealed.size)))
      await guard(raw.put(locator, sealed, { createOnly: true, signal, onProgress: progress }))
      return { replica: stored(locator, sealed.size, true), key }
    }
    return {
      id: entry.id,
      put,
      // Of a file that was there before Drive. What Drive stores itself has no place to go to.
      move: async (replica, _place, sha256) => {
        if (!await isThere(replica, sha256)) throw replaced()
        const made = await put({ size: replica.storedSize, stream: raw.read(replica.locator, 0, replica.storedSize) })
        return { ...made.replica, key: made.key }
      },
      open: async (replica, key, signal) => {
        if (!replica.encrypted) return openReadable(replica, signal)
        const plain = await guard(decrypt(rawReadable(raw, replica.locator, 0, replica.storedSize, signal), key, { signal }))
        return { size: plain.size, read: (start, end) => guardStream(plain.slice(start, end).stream()) }
      },
      isThere,
      remove,
      list: async () =>
        (await guard(raw.list(OBJECTS)))
          .filter(object => object.path.startsWith(own))
          .map(object => ({ locator: object.path, created: object.modified, ready: true })),
      crawl,
    }
  }

  /** Runs `store` with whether the name is free, which it is for no other copy until that is over. */
  const claiming = async <T>(place: Place, plain: string, store: (isFree: boolean) => Promise<T>): Promise<T> => {
    const name = folded(plain)
    if (place.taken || writing.has(name)) return store(false)
    writing.add(name)
    return store(true).finally(() => writing.delete(name))
  }

  return {
    id: entry.id,
    put: async (data, { key = newKey(), place, signal, onProgress } = {}) => {
      if (!place) throw platformError('invalid', 'A readable copy needs the place it belongs at.')
      const plain = placePath(place.path)
      const write = (path: string, createOnly: boolean) => raw.put(path, data, { createOnly, signal, onProgress })
      return claiming(place, plain, async isFree => {
        // A stream can be sent once, so it is not sent to a taken path first.
        let locator = isFree && (data instanceof Blob || (await guard(raw.size(plain))) === null) ? plain : beside(plain, place.tag)
        await guard(write(locator, locator === plain).catch((error: unknown) => {
          if ((error as RawError).code !== 'exists' || !(data instanceof Blob)) throw error
          locator = beside(plain, place.tag)
          return write(locator, false)
        }))
        return { replica: stored(locator, data.size, false), key }
      })
    },
    open: (replica, _key, signal) => openReadable(replica, signal),
    isThere,
    remove,
    list: async () => [],
    inPlace: (replica, place) => {
      if (replica.locator.startsWith('/')) return true
      const plain = folded(placePath(place.path))
      return folded(replica.locator) === plain || folded(untagged(replica.locator)) === plain
    },
    move: async (replica, place, sha256) => {
      if (!await isThere(replica, sha256)) throw replaced()
      const plain = placePath(place.path)
      return claiming(place, plain, async isFree => {
        const isCopied = isFree && await guard(raw.copy(replica.locator, plain, { createOnly: true }).then(() => true, (error: unknown) => {
          if ((error as RawError).code !== 'exists') throw error
          return false
        }))
        if (isCopied) return { ...replica, locator: plain }
        const locator = beside(plain, place.tag)
        await guard(raw.copy(replica.locator, locator))
        return { ...replica, locator }
      })
    },
    crawl,
  }
}
