import type { Picked } from '../../transfer/uploads'

import { showDirectoryPicker, showOpenFilePicker } from '@banou/ponyfill'

type Directory = FileSystemDirectoryHandle & { values: () => AsyncIterable<FileSystemHandle> }

type DropItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }

const cancelled = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

const orNothing = async (pick: () => Promise<Picked[]>): Promise<Picked[]> => {
  try {
    return await pick()
  } catch (error) {
    if (cancelled(error)) return []
    throw error
  }
}

/** A handle and everything under it; a directory adds its own name to the path. */
const walkHandle = async (handle: FileSystemHandle, path: string[]): Promise<Picked[]> => {
  if (handle.kind === 'file') {
    const file = handle as FileSystemFileHandle
    return [{ file: await file.getFile(), handle: file, path }]
  }
  const inner = [...path, handle.name]
  const found: Picked[] = []
  for await (const child of (handle as Directory).values()) found.push(...await walkHandle(child, inner))
  return found
}

// readEntries answers at most 100 entries per call, so it is called until it answers none.
const readAll = (reader: FileSystemDirectoryReader) =>
  new Promise<FileSystemEntry[]>((resolve, reject) => {
    const all: FileSystemEntry[] = []
    const next = () => reader.readEntries(batch => {
      if (batch.length === 0) return resolve(all)
      all.push(...batch)
      next()
    }, reject)
    next()
  })

const walkEntry = async (entry: FileSystemEntry, path: string[]): Promise<Picked[]> => {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
    return [{ file, path }]
  }
  const inner = [...path, entry.name]
  const children = await readAll((entry as FileSystemDirectoryEntry).createReader())
  return (await Promise.all(children.map(child => walkEntry(child, inner)))).flat()
}

const walkAll = async (handles: readonly FileSystemHandle[]) =>
  (await Promise.all(handles.map(handle => walkHandle(handle, [])))).flat()

/** Files chosen in the picker. Must be called straight from the click, which the picker needs. */
export const pickFiles = (): Promise<Picked[]> =>
  orNothing(async () => walkAll(await showOpenFilePicker({ multiple: true })))

/** A folder chosen in the picker, its name the first segment of every path. */
export const pickFolder = (): Promise<Picked[]> => orNothing(async () => walkHandle(await showDirectoryPicker(), []))

/** Everything dropped. The items are read during the event, as the platform requires, and walked after it. */
export const dropped = (transfer: DataTransfer): Promise<Picked[]> => {
  const reads = [...transfer.items].filter(item => item.kind === 'file').map(item => {
    const handle = (item as DropItem).getAsFileSystemHandle?.().catch(() => null)
    const entry = item.webkitGetAsEntry()
    const file = item.getAsFile()
    return async (): Promise<Picked[]> => {
      const native = await handle
      if (native) return walkHandle(native, [])
      // An in-memory File need not have a readable filesystem path. Only folders need a walk.
      if (file && !entry?.isDirectory) return [{ file, path: [] }]
      return entry ? walkEntry(entry, []) : []
    }
  })
  return Promise.all(reads.map(read => read())).then(lists => lists.flat())
}

/** Whether a drag carries files from outside the page. */
export const carriesFiles = (transfer: DataTransfer | null): boolean => transfer?.types.includes('Files') ?? false
