import type { FolderNow, Seen } from '../domain/folder-agreed'

import { isSame } from '../domain/folder-agreed'
import { dirOf, isLeftAlone, joined, nameOf } from '../domain/folder-names'
import { pool } from '../library/sync'
import { isAskedAbout } from './asked-types'

type Entries = { entries: () => AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]> }
type Movable = { move: (into: FileSystemDirectoryHandle, name: string) => Promise<void> }
type Watching = { observe: (handle: FileSystemHandle, options: { recursive: boolean }) => Promise<void>, disconnect: () => void }
type Watched = { type: string, relativePathComponents: readonly string[] }
type Permitted = { queryPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState> }

/**
 * A folder on this device that a person let Drive change. What `write`, `move` and `remove` are told of a file is looked at
 * again right before, and they answer nothing done, `null` or `false`, when something else is there by now. Otherwise the
 * first two answer the file as they left it, so what another program does to it from then on is a change.
 */
export type FolderDisk = {
  /**
   * All in it, but for what is left alone. What is `long` cannot be opened because of its path. Rejects when the folder itself
   * cannot be read, or may not be changed.
   */
  look: () => Promise<FolderNow & { long: ReadonlySet<string> }>
  /** Whether files can be moved in it, which it tries. A browser that has `move` may still have folders where they cannot, as on a phone. */
  canMove: () => Promise<boolean>
  /** The file at `path` as long as it is the one that was `seen`. Its bytes cannot be read any more once it changes. */
  read: (path: string, seen: Seen) => Promise<File | null>
  /** Puts a file where nothing is, or over the one that was `seen`, once all of it is there. */
  write: (path: string, seen: Seen | null, bytes: ReadableStream<Uint8Array>, signal?: AbortSignal) => Promise<Seen | null>
  /** Gives a file another place where nothing is. */
  move: (path: string, seen: Seen, to: string, signal?: AbortSignal) => Promise<Seen | null>
  remove: (path: string, seen: Seen) => Promise<boolean>
  mkdir: (path: string) => Promise<void>
  /** Removes an empty folder. One that holds something Drive leaves alone stays. */
  rmdir: (path: string) => Promise<boolean>
  /**
   * Whether nobody may enter the folder at `path`, or once that is gone the one it was in. The browser lists such a one as
   * empty, and tells it only to who makes something in there.
   */
  isShut: (path: string) => Promise<boolean>
  /**
   * Whether no file, or no folder, can be at `path` because of how long that is, as on Windows from 260 or 248 characters on, with those
   * of the folder itself that no page knows. It makes the folders on the way there.
   */
  isTooLong: (path: string, isDir: boolean) => Promise<boolean>
  /** Whether the browser lets no page have what is called like that, or like a folder above it. Which names those are differs between systems, and changes with time. */
  isRefused: (path: string) => Promise<boolean>
  /** Whether Drive knows the folder again by what `mark` has written into it. */
  isMarked: () => Promise<boolean>
  mark: () => Promise<void>
  /** Takes what Drive keeps for itself out of the folder: what writes that broke off have left, and the mark too when it is `all`. */
  tidy: (all?: boolean) => Promise<void>
  /** Calls `changed` when something changes in it, where the browser tells. Answers what ends that. */
  watch: (changed: () => void) => () => void
}

/** Drive's own folder in there, hidden on most systems. All in it begins with the id of the one that keeps the folder. */
const HOME = '.fkn-drive'
const LISTERS = 16
const READERS = 32
/** From this size on, reading a file once more takes a while. */
const LARGE = 2 ** 20
/** A shorter path has room on every system, unless the folder itself is deeper than people make them. */
const SHORT = 100
/** The files left alone that nobody misses with their folder: what a Mac makes in every one it shows, and what is left of a write that broke off. */
const isLitter = (name: string) => name === '.DS_Store' || name.endsWith('.crswap')
/** What iCloud leaves of a file that it took off the disk. */
const IN_CLOUD = /^\.(.+)\.icloud$/

const extensionOf = (path: string) => /\.[^./]*$/.exec(path)?.[0] ?? ''

export const nameOfError = (error: unknown): unknown => (error as { name?: unknown } | null)?.name
const isNotThere = (error: unknown) => nameOfError(error) === 'NotFoundError'

/** What `ask` answers, or `other` when what it asks for is not there. */
const unlessGone = async <T, U>(ask: Promise<T>, other: U): Promise<T | U> => {
  try {
    return await ask
  } catch (error) {
    if (isNotThere(error)) return other
    throw error
  }
}

/** The end of `work`, or of the wait for it once `signal` says so. */
const unlessAborted = async <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
  const { promise, reject } = Promise.withResolvers<never>()
  const stop = () => reject(signal?.reason)
  signal?.addEventListener('abort', stop, { once: true })
  return Promise.race([work, promise]).finally(() => signal?.removeEventListener('abort', stop))
}

export const canMoveFiles = (): boolean => typeof FileSystemFileHandle === 'function' && 'move' in FileSystemFileHandle.prototype

/** Several computers can keep one folder that another service syncs between them, so each knows it by an `id` of its own. */
export const createFolderDisk = (root: FileSystemDirectoryHandle, id = '', now: () => number = Date.now): FolderDisk => {
  const dirAt = async (path: string, create = false): Promise<FileSystemDirectoryHandle> => {
    let dir = root
    for (const name of path === '' ? [] : path.split('/')) dir = await dir.getDirectoryHandle(name, { create })
    return dir
  }
  const handleAt = async (path: string) => (await dirAt(dirOf(path))).getFileHandle(nameOf(path))
  const seenIn = ({ size, lastModified }: File): Seen => ({ size, modified: lastModified })
  const fileAt = async (path: string): Promise<File | null> => unlessGone(handleAt(path).then(handle => handle.getFile()), null)
  const seenAt = async (path: string) => {
    const file = await fileAt(path)
    return file && seenIn(file)
  }
  /** Whether nothing is there, a folder neither. */
  const isFree = async (path: string): Promise<boolean> => {
    const isTaken = handleAt(path).then(() => true, (error: unknown) => {
      if (nameOfError(error) === 'TypeMismatchError') return true
      throw error
    })
    return !await unlessGone(isTaken, false)
  }
  const isAsSeen = async (path: string, seen: Seen | null) => (seen ? isSame(await seenAt(path), seen) : isFree(path))
  const read = async (path: string, seen: Seen) => {
    const file = await fileAt(path)
    return file && isSame(seenIn(file), seen) ? file : null
  }
  const remove = async (path: string, seen: Seen) => {
    const dir = await unlessGone(dirAt(dirOf(path)), null)
    if (!dir || !await isAsSeen(path, seen)) return false
    await dir.removeEntry(nameOf(path))
    return true
  }
  /** Moves a file that is as `was` to `path`, over the one that was `seen` there. The browser goes over any without a word, so the look comes last. */
  const moveTo = async (handle: FileSystemFileHandle, was: Seen, path: string, seen: Seen | null, signal?: AbortSignal): Promise<Seen | null> => {
    const dir = await dirAt(dirOf(path), true)
    if (!await isAsSeen(path, seen)) return null
    signal?.throwIfAborted()
    const began = now()
    // Chrome may ask about types that it did not ask about when Drive was made, and nobody may be there to answer.
    await unlessAborted((handle as unknown as Movable).move(dir, nameOf(path)), signal)
    // On Windows it then marks the file as one from the web, which gives it a new time. A small one is left to be read again, as somebody may have saved it just then.
    const is = was.size < LARGE ? null : await seenAt(path)
    return is?.size === was.size && is.modified >= began ? is : was
  }
  /** Writes a file at `path` itself, over the one that was `seen` there, for what Chrome asks about before it moves it, or what has to keep its rights. */
  const writeAt = async (path: string, seen: Seen | null, bytes: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<Seen | null> => {
    const name = nameOf(path)
    let writable: FileSystemWritableFileStream | undefined
    let size = 0
    const counting = new TransformStream<Uint8Array, Uint8Array>({ transform: (part, controller) => {
      size += part.length
      controller.enqueue(part)
    } })
    try {
      const dir = await dirAt(dirOf(path), true)
      if (!await isAsSeen(path, seen)) return null
      const file = await dir.getFileHandle(name, { create: true })
      const made = seen ? null : seenIn(await file.getFile())
      // One with something in it is not the one just made.
      if (made && made.size > 0) return null
      // Nobody is to find an empty file there. Where another program has opened it already, it stays until it is written over.
      const isGone = made && await dir.removeEntry(name).then(() => true, () => false)
      // Chrome writes beside it until all is there, which stays when it crashes.
      await dir.removeEntry(`${name}.crswap`).catch(() => {})
      writable = await file.createWritable()
      await bytes.pipeThrough(counting).pipeTo(writable, { signal, preventClose: true })
      if (!await isAsSeen(path, isGone ? null : made ?? seen)) return null
      await writable.close()
      // Only now, as on Windows the browser marks the file as one from the web in the end, which gives it that time.
      const closed = now()
      // Another one can be there by now, also with an older time, as from a backup.
      const written = seenIn(await file.getFile())
      return written.size === size && written.modified <= closed ? written : null
    } finally {
      await Promise.allSettled([writable?.abort(), bytes.cancel()])
    }
  }

  /** Makes a hidden file in `dir` and removes it again. Its name has `length` characters, or the 11 that fit into every folder. */
  const tryIn = async (dir: FileSystemDirectoryHandle, length = 0) => {
    const name = `.fkn-${crypto.randomUUID().slice(0, 6)}`.padEnd(length, '-')
    await dir.getFileHandle(name, { create: true })
    await dir.removeEntry(name)
  }

  const tidy = async (all = false) => {
    const home = await unlessGone(root.getDirectoryHandle(HOME), null)
    if (!home) return
    const names: string[] = []
    for await (const [name] of (home as unknown as Entries).entries()) if (name.startsWith(`${id}.`) || (all && name === id)) names.push(name)
    for (const name of names) await home.removeEntry(name).catch(() => {})
    if (all) await root.removeEntry(HOME).catch(() => {})
  }

  return {
    look: async () => {
      const permission = await (root as Permitted).queryPermission?.({ mode: 'readwrite' }) ?? 'granted'
      if (permission !== 'granted') throw new DOMException('The browser asks a person first.', 'NotAllowedError')
      const files = new Map<string, Seen | null>()
      const dirs = new Set<string>()
      const closed = new Set<string>()
      const long = new Set<string>()
      const found: { path: string, handle: FileSystemFileHandle }[] = []
      let level = [{ path: '', dir: root }]
      while (level.length > 0) {
        const next: typeof level = []
        await pool(level, LISTERS, async ({ path: at, dir }) => {
          try {
            for await (const [name, handle] of (dir as unknown as Entries).entries()) {
              const path = joined(at, name)
              const inCloud = IN_CLOUD.exec(name)?.[1]
              if (inCloud !== undefined && !isLeftAlone(inCloud)) files.set(joined(at, inCloud), null)
              if (isLeftAlone(name)) continue
              if (handle.kind === 'file') {
                found.push({ path, handle })
              } else {
                dirs.add(path)
                next.push({ path, dir: handle })
              }
            }
          } catch (error) {
            if (at === '') throw error
            closed.add(at)
            if (isNotThere(error)) long.add(at)
          }
        })
        level = next
      }
      await pool(found, READERS, async ({ path, handle }) => {
        // One that is listed is there, also where the browser says that it cannot be found, as on Windows of a path that is too long.
        const file = await handle.getFile().catch((error: unknown) => {
          if (isNotThere(error)) long.add(path)
          return null
        })
        files.set(path, file && seenIn(file))
      })
      return { files, dirs, closed, long }
    },
    canMove: async () => {
      try {
        const file = await (await dirAt(HOME, true)).getFileHandle(`${id}.1`, { create: true })
        return await moveTo(file, seenIn(await file.getFile()), joined(HOME, `${id}.2`), null) !== null
      } catch {
        return false
      } finally {
        await tidy(true).catch(() => {})
      }
    },
    read,
    write: async (path, seen, bytes, signal) => {
      // On a Mac and on Linux most programs have no extension, and could not be run any more with another file in their place.
      if (isAskedAbout(path) || (seen && extensionOf(path) === '')) return writeAt(path, seen, bytes, signal)
      const home = await root.getDirectoryHandle(HOME, { create: true })
      // With its own extension, as Chrome reads all of a file that gets another one before it moves it: 1.3 s for 300 MB, after the last look.
      const name = `${id}.${crypto.randomUUID()}${extensionOf(path)}`
      const file = await home.getFileHandle(name, { create: true })
      let written: Seen | null = null
      try {
        await bytes.pipeTo(await file.createWritable(), { signal })
        written = await moveTo(file, seenIn(await file.getFile()), path, seen, signal)
        return written
      } finally {
        if (!written) await home.removeEntry(name).catch(() => {})
      }
    },
    move: async (path, seen, to, signal) => {
      const file = await read(path, seen)
      if (!file) return null
      if (!isAskedAbout(to)) return moveTo(await handleAt(path), seen, to, null, signal)
      const written = await writeAt(to, null, file.stream(), signal)
      // A person who has removed the new one by now keeps the old one, which may be nowhere else.
      if (!written || !await isAsSeen(to, written)) return null
      try {
        await remove(path, seen)
      } catch (error) {
        // A program has the old one open, so the new one goes again: every try would leave one more.
        await remove(to, written)
        throw error
      }
      return written
    },
    remove,
    mkdir: async path => void await dirAt(path, true),
    rmdir: async path => {
      const dir = await unlessGone(dirAt(path), null)
      if (!dir) return true
      const names: string[] = []
      for await (const [name] of (dir as unknown as Entries).entries()) names.push(name)
      if (!names.every(isLitter)) return false
      for (const name of names) await dir.removeEntry(name)
      // Chrome does not list everything, and refuses to remove a folder that holds something it did not list.
      return (await dirAt(dirOf(path))).removeEntry(nameOf(path)).then(() => true, (error: unknown) => {
        if (nameOfError(error) === 'InvalidModificationError') return false
        throw error
      })
    },
    isTooLong: async (path, isDir) => {
      if (path.length < SHORT) return false
      try {
        const dir = await dirAt(isDir ? path : dirOf(path), true)
        if (!isDir) await tryIn(dir, nameOf(path).length + (isAskedAbout(path) ? '.crswap'.length : 0))
        return false
      } catch (error) {
        return isNotThere(error) || nameOfError(error) === 'InvalidStateError'
      }
    },
    isShut: async path => {
      let dir = root
      for (const each of path.split('/')) {
        const next = await dir.getDirectoryHandle(each).catch(() => null)
        if (!next) break
        dir = next
      }
      return tryIn(dir).then(() => false, () => true)
    },
    isRefused: async path => {
      // The browser looks at each name alone, and at none in a folder that is not there.
      const asked = path.split('/').map(name => root.getFileHandle(name).then(() => false, (error: unknown) => error instanceof TypeError))
      return (await Promise.all(asked)).includes(true)
    },
    isMarked: () => unlessGone(handleAt(joined(HOME, id)).then(() => true), false),
    mark: async () => void await (await root.getDirectoryHandle(HOME, { create: true })).getFileHandle(id, { create: true }),
    tidy,
    watch: changed => {
      const { FileSystemObserver } = globalThis as unknown as { FileSystemObserver?: new (tell: (records: readonly Watched[]) => void) => Watching }
      if (!FileSystemObserver) return () => {}
      const observer = new FileSystemObserver(records => {
        if (records.some(({ relativePathComponents }) => !relativePathComponents.some(isLeftAlone))) changed()
      })
      observer.observe(root, { recursive: true }).catch(() => {})
      return () => observer.disconnect()
    },
  }
}
