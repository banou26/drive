import type { LocalHandles } from '../local-handles'
import type { RawEntry, RawStore } from '../raw'

import { rawError } from '../raw'
import { emptyStream, lazyStream } from './http'
import { moveByCopy } from './move'
import { probe } from './probe'

type Listable = { entries: () => AsyncIterable<[string, FileSystemDirectoryHandle | FileSystemFileHandle]> }

const nameOf = (error: unknown) => (error as { name?: unknown } | null)?.name

const isMissing = (error: unknown) => nameOf(error) === 'NotFoundError' || nameOf(error) === 'TypeMismatchError'

const translate = (error: unknown): never => {
  if (typeof (error as { code?: unknown } | null)?.code === 'string') throw error
  if (isMissing(error)) throw rawError('not-found', String(error))
  if (nameOf(error) === 'NotAllowedError' || nameOf(error) === 'SecurityError') throw rawError('denied', String(error))
  throw rawError('unavailable', String(error))
}

const split = (path: string) => {
  const parts = path.split('/')
  return { folders: parts.slice(0, -1), name: parts.at(-1) ?? '' }
}

/** A folder on this device, over the handle `handles` keeps for `backendId`. Without the handle or its permission, every call rejects `denied`. */
export const createLocalStore = (backendId: string, handles: LocalHandles): RawStore => {
  const root = async () => {
    const handle = await handles.get(backendId)
    if (!handle || (await handles.permission(backendId)) !== 'granted') throw rawError('denied', 'This folder is not open in this browser')
    return handle
  }

  const folderOf = async (folders: string[], create: boolean) => {
    let folder = await root()
    for (const name of folders) folder = await folder.getDirectoryHandle(name, { create })
    return folder
  }

  const fileOf = async (path: string) => {
    const { folders, name } = split(path)
    return (await (await folderOf(folders, false)).getFileHandle(name)).getFile()
  }

  const has = (folder: FileSystemDirectoryHandle, name: string) =>
    folder.getFileHandle(name).then(() => true, (error: unknown) => (isMissing(error) ? false : translate(error)))

  const write = async (path: string, size: number, source: ReadableStream<Uint8Array>, options: Parameters<RawStore['put']>[2] = {}) => {
    const { createOnly, signal, onProgress } = options
    const { folders, name } = split(path)
    const folder = await folderOf(folders, true)
    const existed = await has(folder, name)
    if (createOnly && existed) {
      await source.cancel().catch(() => {})
      throw rawError('exists', `${path} already exists`)
    }
    const writable = await (await folder.getFileHandle(name, { create: true })).createWritable()
    const reader = source.getReader()
    try {
      let loaded = 0
      while (true) {
        const next = await reader.read()
        if (signal?.aborted) throw signal.reason
        if (next.done) break
        loaded += next.value.byteLength
        if (loaded > size) throw rawError('unavailable', 'The stream is longer than its size')
        await writable.write(next.value as Uint8Array<ArrayBuffer>)
        onProgress?.(loaded)
      }
      if (loaded !== size) throw rawError('unavailable', 'The stream is shorter than its size')
      await writable.close()
    } catch (error) {
      await reader.cancel(error).catch(() => {})
      await writable.abort().catch(() => {})
      if (!existed) await folder.removeEntry(name).catch(() => {})
      throw error
    }
  }

  const walk = async (folder: FileSystemDirectoryHandle, at: string): Promise<RawEntry[]> => {
    const entries: RawEntry[] = []
    for await (const [name, handle] of (folder as unknown as Listable).entries()) {
      const path = at ? `${at}/${name}` : name
      if (handle.kind === 'directory') entries.push(...await walk(handle as FileSystemDirectoryHandle, path))
      else {
        const file = await (handle as FileSystemFileHandle).getFile()
        entries.push({ path, size: file.size, modified: file.lastModified })
      }
    }
    return entries
  }

  const store: Omit<RawStore, 'move' | 'test'> = {
    put: (path, data, options) =>
      write(path, data.size, data instanceof Blob ? data.stream() : data.stream, options).catch(translate),
    read: (path, start, end) =>
      end <= start ? emptyStream() : lazyStream(async () => (await fileOf(path).catch(translate)).slice(start, end).stream()),
    size: path => fileOf(path).then(file => file.size, (error: unknown) => (isMissing(error) ? null : translate(error))),
    remove: async path => {
      const { folders, name } = split(path)
      await folderOf(folders, false).then(folder => folder.removeEntry(name)).catch((error: unknown) => {
        if (!isMissing(error)) translate(error)
      })
    },
    copy: async (from, to, options = {}) => {
      const file = await fileOf(from).catch(translate)
      await write(to, file.size, file.stream(), { createOnly: options.createOnly }).catch(translate)
    },
    list: async prefix => {
      const folder = await folderOf(prefix ? prefix.split('/') : [], false).catch((error: unknown) => (isMissing(error) ? null : translate(error)))
      return folder ? walk(folder, prefix) : []
    },
  }
  return { ...store, move: moveByCopy(store), test: () => probe(store) }
}
