import { done, openDeviceDb, request } from './device-db'

/** The folder a local backend stores in, chosen on this device and kept in this browser. */
export type LocalHandles = {
  get: (backendId: string) => Promise<FileSystemDirectoryHandle | null>
  set: (backendId: string, handle: FileSystemDirectoryHandle) => Promise<void>
  remove: (backendId: string) => Promise<void>
  /** `none` when there is no folder, or reading and writing it was refused. */
  permission: (backendId: string) => Promise<'granted' | 'prompt' | 'none'>
  /** Asks the person for read and write access. Needs a user gesture. */
  request: (backendId: string) => Promise<boolean>
}

type Permissions = {
  queryPermission?: (descriptor: { mode: 'readwrite' }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode: 'readwrite' }) => Promise<PermissionState>
}

const access = (handles: Pick<LocalHandles, 'get' | 'set' | 'remove'>): LocalHandles => ({
  ...handles,
  permission: async backendId => {
    const handle = await handles.get(backendId) as (FileSystemDirectoryHandle & Permissions) | null
    if (!handle) return 'none'
    const state = await handle.queryPermission?.({ mode: 'readwrite' }).catch(() => 'denied' as const) ?? 'granted'
    return state === 'denied' ? 'none' : state
  },
  request: async backendId => {
    const handle = await handles.get(backendId) as (FileSystemDirectoryHandle & Permissions) | null
    if (!handle) return false
    return (await handle.requestPermission?.({ mode: 'readwrite' }).catch(() => 'denied' as const) ?? 'granted') === 'granted'
  },
})

export const createMemoryLocalHandles = (): LocalHandles => {
  const handles = new Map<string, FileSystemDirectoryHandle>()
  return access({
    get: async backendId => handles.get(backendId) ?? null,
    set: async (backendId, handle) => {
      handles.set(backendId, handle)
    },
    remove: async backendId => {
      handles.delete(backendId)
    },
  })
}

const STORE = 'handles'

/** Handles in the device database, see `openDeviceDb`. Falls back to memory when the database cannot be opened. */
export const createIdbLocalHandles = (libraryId: string, factory: IDBFactory | undefined = globalThis.indexedDB): LocalHandles => {
  let opened: Promise<IDBDatabase | null> | null = null
  const fallback = createMemoryLocalHandles()
  const db = () => {
    opened ??= openDeviceDb(libraryId, factory)
    return opened
  }
  const write = async (change: (store: IDBObjectStore) => void) => {
    const database = await db()
    if (!database) return false
    const transaction = database.transaction(STORE, 'readwrite')
    change(transaction.objectStore(STORE))
    await done(transaction)
    return true
  }
  return access({
    get: async backendId => {
      const database = await db()
      if (!database) return fallback.get(backendId)
      const found = await request(database.transaction(STORE, 'readonly').objectStore(STORE).get(backendId))
      return (found as FileSystemDirectoryHandle | undefined) ?? null
    },
    set: async (backendId, handle) => {
      if (!await write(store => store.put(handle, backendId))) await fallback.set(backendId, handle)
    },
    remove: async backendId => {
      if (!await write(store => store.delete(backendId))) await fallback.remove(backendId)
    },
  })
}
