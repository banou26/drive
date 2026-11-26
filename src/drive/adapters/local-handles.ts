export type LocalWritable = {
  write: (chunk: Uint8Array<ArrayBuffer> | Blob) => Promise<void>
  close: () => Promise<void>
  abort?: () => Promise<void>
}

export type LocalFileHandle = {
  kind: 'file'
  name: string
  getFile: () => Promise<File>
  createWritable: () => Promise<LocalWritable>
}

export type LocalDirectoryHandle = {
  kind: 'directory'
  name: string
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<LocalDirectoryHandle>
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<LocalFileHandle>
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>
  queryPermission?: (descriptor: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>
}

export type LocalHandleStore = {
  get: (backendId: string) => Promise<LocalDirectoryHandle | null>
  set: (backendId: string, handle: LocalDirectoryHandle) => Promise<void>
  delete: (backendId: string) => Promise<void>
}

export type LocalHandleState = 'missing' | 'granted' | 'prompt' | 'denied'

export const makeLocalHandleKey = (accountName: string | null, backendId: string): string =>
  accountName ? `${accountName}\0${backendId}` : backendId

export const checkLocalHandleState = async (
  store: LocalHandleStore,
  key: string,
): Promise<LocalHandleState> => {
  const handle = await store.get(key)
  if (!handle) return 'missing'
  if (!handle.queryPermission) return 'granted'
  const state = await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied' as PermissionState)
  return state
}

export const requestLocalHandlePermission = async (
  store: LocalHandleStore,
  key: string,
): Promise<LocalHandleState> => {
  const handle = await store.get(key)
  if (!handle) return 'missing'
  if (!handle.requestPermission) return 'granted'
  const state = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied' as PermissionState)
  return state
}

const DB_NAME = 'drive-local-handles'
const STORE_NAME = 'handles'

export const isLocalFolderSupported = (): boolean =>
  typeof window !== 'undefined'
  && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'

export const pickLocalDirectory = async (): Promise<LocalDirectoryHandle> => {
  const picker = (window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<LocalDirectoryHandle>
  }).showDirectoryPicker
  if (typeof picker !== 'function') {
    throw new Error('This browser does not support direct local folder access')
  }
  return picker({ mode: 'readwrite' })
}

export const createMemoryLocalHandleStore = (): LocalHandleStore => {
  const handles = new Map<string, LocalDirectoryHandle>()
  return {
    get: async (id) => handles.get(id) ?? null,
    set: async (id, handle) => { handles.set(id, handle) },
    delete: async (id) => { handles.delete(id) },
  }
}

export const createLocalHandleStore = (): LocalHandleStore => {
  const fallback = createMemoryLocalHandleStore()
  let dbPromise: Promise<IDBDatabase | null> | null = null

  const getDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null)
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      req.onsuccess = () => {
        const db = req.result
        db.onclose = () => { dbPromise = null }
        db.onversionchange = () => {
          dbPromise = null
          db.close()
        }
        resolve(db)
      }
      req.onerror = () => {
        dbPromise = null
        resolve(null)
      }
    })
    return dbPromise
  }

  return {
    get: async (backendId) => {
      const db = await getDb()
      if (!db) return fallback.get(backendId)
      return new Promise((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).get(backendId)
        req.onsuccess = () => resolve((req.result as LocalDirectoryHandle | undefined) ?? null)
        req.onerror = () => {
          void fallback.get(backendId).then(resolve)
        }
      })
    },
    set: async (backendId, handle) => {
      await fallback.set(backendId, handle)
      const db = await getDb()
      if (!db) return
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(handle, backendId)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('Failed to store folder handle'))
      })
    },
    delete: async (backendId) => {
      await fallback.delete(backendId)
      const db = await getDb()
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).delete(backendId)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },
  }
}
