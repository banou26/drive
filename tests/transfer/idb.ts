/** Just enough IndexedDB for the device database: values are cloned on put with `structuredClone`, as the real one does. */
export const fakeIndexedDB = (): IDBFactory => {
  const databases = new Map<string, Map<string, Map<IDBValidKey, unknown>>>()

  const request = <T>(produce: () => T) => {
    const req = { result: undefined as T | undefined, error: null as unknown, onsuccess: null as null | (() => void), onerror: null as null | (() => void) }
    setTimeout(() => {
      try {
        req.result = produce()
        req.onsuccess?.()
      } catch (error) {
        req.error = error
        req.onerror?.()
      }
    })
    return req
  }

  const database = (stores: Map<string, Map<IDBValidKey, unknown>>) => ({
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => stores.set(name, new Map()),
    transaction: (name: string) => {
      const store = stores.get(name) ?? new Map()
      const transaction = { oncomplete: null as null | (() => void), onerror: null, onabort: null, commit: () => {}, objectStore: () => objectStore }
      const objectStore = {
        put: (value: unknown, key: IDBValidKey) => {
          const copy = structuredClone(value)
          return request(() => store.set(key, copy))
        },
        delete: (key: IDBValidKey) => request(() => store.delete(key)),
        get: (key: IDBValidKey) => request(() => structuredClone(store.get(key))),
        getAll: () => request(() => [...store.values()].map(value => structuredClone(value))),
      }
      setTimeout(() => setTimeout(() => transaction.oncomplete?.()))
      return transaction
    },
  })

  return {
    open: (name: string) => {
      const fresh = !databases.has(name)
      const stores = databases.get(name) ?? new Map()
      databases.set(name, stores)
      const req = { result: database(stores), onupgradeneeded: null as null | (() => void), onsuccess: null as null | (() => void) }
      setTimeout(() => {
        if (fresh) req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  } as unknown as IDBFactory
}
