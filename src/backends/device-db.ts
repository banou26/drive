/**
 * The object stores of `drive:<libraryId>`: unfinished uploads, the folder handles of local backends, the folders that are
 * kept like Drive, and what each of those and Drive last agreed on.
 */
export const DEVICE_STORES = ['jobs', 'handles', 'folders', 'agreed'] as const

export const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

export const done = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })

/**
 * Opens the IndexedDB database `drive:<libraryId>`, the only state Drive keeps on the device. Every opener goes
 * through here, so each sees the same version and every store. `null` when there is no IndexedDB or it cannot open.
 */
export const openDeviceDb = (libraryId: string, factory: IDBFactory | undefined = globalThis.indexedDB): Promise<IDBDatabase | null> =>
  (async () => {
    if (!factory) return null
    const req = factory.open(`drive:${libraryId}`, DEVICE_STORES.length)
    req.onupgradeneeded = () => {
      for (const name of DEVICE_STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
    }
    const db = await request(req)
    db.onversionchange = () => db.close()
    return db
  })().catch(() => null)
