import type { Disk } from './disk'

import { dirOf, joined, nameOf } from '../../src/domain/folder-names'
import { createDisk } from './disk'

const MAX_TEXT = 1_048_576

const extensionOf = (path: string) => /\.[^./]*$/.exec(path)?.[0] ?? ''
const error = (name: string) => new DOMException(`The disk says ${name}`, name)

/** What Chrome asks a person about in a window before it moves a file to such a name, which nobody answers here. No version has asked about `.new` yet. */
const ASKED = /\.(?:py|new)$/i

/** A file as it was once a page has got it: its bytes cannot be read any more when another is there. */
const guarded = <T extends Blob>(blob: T, check: () => Promise<void>, size?: number): T =>
  new Proxy(blob, { get: (target, key) => {
    if (key === 'size' && size !== undefined) return size
    const value: unknown = Reflect.get(target, key, target)
    if (key === 'slice') return (...args: Parameters<Blob['slice']>) => guarded(target.slice(...args), check)
    if (key === 'stream') {
      return () => {
        const reader = target.stream().getReader()
        return new ReadableStream({ pull: async controller => {
          await check()
          const next = await reader.read()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        } })
      }
    }
    return typeof value === 'function' ? async (...args: unknown[]) => {
      await check()
      return value.apply(target, args) as unknown
    } : value
  } })

type Watching = {
  cutIn?: () => Promise<void> | void
  permission?: () => PermissionState
  now?: () => number
  /** Names that Chrome neither shows a page nor lets it make, like those of `.ini` files on Windows. */
  refuses?: (name: string) => boolean
  /** How many bytes of a file still fit on the disk. */
  room?: () => number
  /** A folder of Android has `move` too, but a file there cannot get another address. */
  isFixed?: boolean
  isWindows?: boolean
}

/**
 * `disk` as a page gets it from the File System Access API, as measured in Chrome 158: a handle is a path, what is written is
 * in `<name>.crswap` beside it until it is closed, with the time of the last write, and nobody can remove either meanwhile.
 * `move` goes over what is there and keeps the time, and only an empty folder can be removed. Only what is written over
 * keeps its rights. On Windows each file is marked as one from the web once it is written or moved, which gives it that time.
 * One whose path is too long is listed, but not found by any other call.
 * `cutIn` runs before each look and each write, where other programs come in between.
 */
export const open = (disk: Disk, { cutIn = () => {}, permission = () => 'granted', now = Date.now, refuses = () => false, room = () => Infinity, isFixed = false, isWindows = false }: Watching = {}): FileSystemDirectoryHandle => {
  const { files, dirs, closed, shut, unreadable, held, isTooLong } = disk
  const paths = new WeakMap<object, string>()
  const locked = new Set<string>()

  const fileHandle = (first: string) => {
    let path = first
    const handle = {
      kind: 'file',
      get name() {
        return nameOf(path)
      },
      isSameEntry: async (other: object) => paths.get(other) === path,
      getFile: async () => {
        await cutIn()
        const file = files.get(path)
        if (!file || isTooLong(path)) throw error('NotFoundError')
        if (unreadable.has(path)) throw error('NotReadableError')
        return guarded(new File([file.raw ?? file.bytes], nameOf(path), { lastModified: file.modified }), async () => {
          await cutIn()
          if (files.get(path) !== file || held.get(path) === false) throw error('NotReadableError')
        }, file.size)
      },
      createWritable: async () => {
        await cutIn()
        if (dirOf(path) !== '' && !dirs.has(dirOf(path))) throw error('NotFoundError')
        const parts: BlobPart[] = []
        let swap = `${path}.crswap`
        for (let count = 1; files.has(swap); count++) swap = `${path}.${count}.crswap`
        if (isTooLong(swap)) throw error('NotFoundError')
        const [place, written] = [path, { bytes: '', modified: now() }]
        files.set(swap, written)
        for (const each of [place, swap]) locked.add(each)
        const done = () => {
          for (const each of [place, swap]) locked.delete(each)
          return files.get(swap) === written && files.delete(swap)
        }
        const stream = new WritableStream<BlobPart>({
          write: async part => {
            await cutIn()
            parts.push(part)
            written.modified = now()
          },
          close: async () => {
            const raw = new Blob(parts)
            const bytes = raw.size > MAX_TEXT ? '' : await raw.text()
            const isThere = done()
            if (raw.size > room()) throw error('QuotaExceededError')
            if (!isThere) throw error('NotFoundError')
            if (held.has(place)) throw error('InvalidStateError')
            files.set(place, { bytes, modified: isWindows ? now() : written.modified, raw, isProgram: files.get(place)?.isProgram })
          },
          abort: () => void done(),
        })
        return Object.assign(stream, { write: async (part: BlobPart) => {
          const writer = stream.getWriter()
          await writer.write(part).finally(() => writer.releaseLock())
        } })
      },
      move: async (into: object, name: string) => {
        if (isFixed) throw error('InvalidModificationError')
        if (ASKED.test(name)) await new Promise(() => {})
        // It reads all of a file that gets another extension first, and does not look again at what is there by then. The same goes for a name without one, which is left out here.
        if (extensionOf(name) !== '' && extensionOf(name) !== extensionOf(path)) await cutIn()
        const [file, dir] = [files.get(path), paths.get(into)]
        if (!file || dir === undefined || (dir !== '' && !dirs.has(dir))) throw error('NotFoundError')
        const to = disk.spelled(joined(dir, name)) ?? joined(dir, name)
        if (dirs.has(to)) throw error('InvalidModificationError')
        if (held.has(path) || held.has(to) || shut.has(dir) || isTooLong(to)) throw error('InvalidStateError')
        files.delete(path)
        files.set(to, isWindows ? { ...file, modified: now() } : file)
        path = to
        paths.set(handle, to)
      },
    }
    paths.set(handle, path)
    return handle as unknown as FileSystemFileHandle
  }

  const folderHandle = (path: string): FileSystemDirectoryHandle => {
    const isThere = () => path === '' || dirs.has(path)
    /** What is called `name` in here, or what `make` puts there. */
    const at = (name: string, isDir: boolean, make: ((path: string) => void) | null) => {
      if (refuses(name)) throw new TypeError('Name is not allowed.')
      if (!isThere()) throw error('NotFoundError')
      if (shut.has(path)) throw error(make ? 'NoModificationAllowedError' : 'NotFoundError')
      const wanted = joined(path, name)
      if (isTooLong(wanted, isDir)) throw error(isDir && make && !isTooLong(wanted) ? 'InvalidStateError' : 'NotFoundError')
      const there = disk.spelled(wanted)
      if (there !== undefined && dirs.has(there) !== isDir) throw error('TypeMismatchError')
      if (there === undefined && !make) throw error('NotFoundError')
      if (there === undefined) make?.(wanted)
      return there ?? wanted
    }
    const handle = {
      kind: 'directory',
      name: nameOf(path),
      queryPermission: async () => permission(),
      requestPermission: async () => permission(),
      isSameEntry: async (other: object) => paths.get(other) === path,
      resolve: async (other: object) => {
        const there = paths.get(other)
        if (there === undefined) return null
        if (there === path) return []
        return path === '' || there.startsWith(`${path}/`) ? there.slice(path === '' ? 0 : path.length + 1).split('/') : null
      },
      entries: async function* () {
        await cutIn()
        if (!isThere() || isTooLong(path, true)) throw error('NotFoundError')
        if (closed.has(path)) throw error('NoModificationAllowedError')
        if (shut.has(path)) return
        const inside = [...[...dirs].map(each => [each, folderHandle] as const), ...[...files.keys()].map(each => [each, fileHandle] as const)]
        for (const [each, make] of inside.filter(([each]) => dirOf(each) === path && !refuses(nameOf(each)))) yield [nameOf(each), make(each)]
      },
      getDirectoryHandle: async (name: string, { create = false } = {}) => folderHandle(at(name, true, create ? each => void dirs.add(each) : null)),
      getFileHandle: async (name: string, { create = false } = {}) => {
        await cutIn()
        return fileHandle(at(name, false, create ? each => void files.set(each, { bytes: '', modified: now() }) : null))
      },
      removeEntry: async (name: string, { recursive = false } = {}) => {
        const there = disk.spelled(joined(path, name))
        if (there === undefined) throw error('NotFoundError')
        if (locked.has(there)) throw error('NoModificationAllowedError')
        if (held.has(there)) throw error('InvalidStateError')
        if (!recursive && [...files.keys(), ...dirs].some(each => each.startsWith(`${there}/`))) throw error('InvalidModificationError')
        disk.remove(there)
      },
    }
    paths.set(handle, path)
    return handle as unknown as FileSystemDirectoryHandle
  }
  return folderHandle('')
}

/** A folder that nobody else changes, with these files. */
export const directory = (files: Record<string, string> = {}): FileSystemDirectoryHandle => open(createDisk({ files }))
