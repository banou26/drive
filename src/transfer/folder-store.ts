import type { Agreed, Changes, Row } from '../domain/folder-agreed'
import type { Id } from '../domain/types'

import { done, openDeviceDb, request } from '../backends/device-db'

/** A folder on this device that is kept like Drive. Only this browser knows of it. */
export type KeptFolder = { id: Id, name: string, handle: FileSystemDirectoryHandle }

export type FolderStore = {
  all: () => Promise<KeptFolder[]>
  /** Adds a folder, or takes the place of the one with this id. */
  put: (folder: KeptFolder) => Promise<void>
  /** Forgets the folder, and all that was agreed. */
  remove: (id: Id) => Promise<void>
  agreed: (id: Id) => Promise<{ rows: Map<string, Row>, dirs: Map<string, Id> }>
  /** Keeps what changed, but nothing for a folder that is not there any more: another tab may have removed it. */
  save: (id: Id, changes: Changes) => Promise<void>
}

const FOLDERS = 'folders'
const AGREED = 'agreed'

/** The key says whose it is, whether a folder or a file, and where. */
type Key = [folder: Id, kind: 'dir' | 'file', path: string]

const everythingOf = (id: Id) => IDBKeyRange.bound([id], [id, []])

/**
 * The folders in the device database, see `openDeviceDb`. They hold names, which the privacy page says. Without a database
 * there is none: what was agreed has to outlive the page.
 */
export const createFolderStore = (libraryId: string, factory: IDBFactory | undefined = globalThis.indexedDB): FolderStore => {
  let opened: Promise<IDBDatabase | null> | null = null
  const db = () => {
    opened ??= openDeviceDb(libraryId, factory)
    return opened
  }
  const change = async (run: (folders: IDBObjectStore, agreed: IDBObjectStore) => void) => {
    const database = await db()
    if (!database) throw new Error('This browser keeps nothing for Drive.')
    const transaction = database.transaction([FOLDERS, AGREED], 'readwrite')
    run(transaction.objectStore(FOLDERS), transaction.objectStore(AGREED))
    await done(transaction)
  }
  return {
    all: async () => {
      const database = await db()
      return database ? request(database.transaction(FOLDERS, 'readonly').objectStore(FOLDERS).getAll() as IDBRequest<KeptFolder[]>) : []
    },
    put: folder => change(folders => void folders.put(folder, folder.id)),
    remove: id => change((folders, agreed) => {
      folders.delete(id)
      agreed.delete(everythingOf(id))
    }),
    agreed: async id => {
      const database = await db()
      const rows = new Map<string, Row>()
      const dirs = new Map<string, Id>()
      if (!database) return { rows, dirs } satisfies Agreed
      const store = database.transaction(AGREED, 'readonly').objectStore(AGREED)
      const [keys, values] = await Promise.all([
        request(store.getAllKeys(everythingOf(id)) as IDBRequest<IDBValidKey[]>),
        request(store.getAll(everythingOf(id)) as IDBRequest<Array<Row | Id>>),
      ])
      for (const [at, value] of values.entries()) {
        const [, , path] = keys[at] as Key
        if (typeof value === 'string') dirs.set(path, value)
        else rows.set(path, value)
      }
      return { rows, dirs }
    },
    save: (id, { rows, dirs }) => change((folders, agreed) => {
      const put = (kind: 'dir' | 'file', path: string, value: Row | Id | null) => {
        const key: Key = [id, kind, path]
        if (value === null) agreed.delete(key)
        else agreed.put(value, key)
      }
      const known = folders.get(id)
      known.onsuccess = () => {
        if (known.result === undefined) return
        for (const [path, row] of rows) put('file', path, row)
        for (const [path, node] of dirs) put('dir', path, node)
      }
    }),
  }
}
