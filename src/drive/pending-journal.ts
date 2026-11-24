import type { UploadAttachment } from './store'

export type PendingUploadRecord = {
  url: string
  accountName: string
  attachment: UploadAttachment
}

export type PendingUploadJournal = {
  put: (accountName: string, attachment: UploadAttachment) => Promise<void>
  remove: (urls: readonly string[]) => Promise<void>
  list: (accountName: string) => Promise<UploadAttachment[]>
}

const DB_NAME = 'drive-pending-uploads'
const STORE_NAME = 'pending'

export const createMemoryJournal = (): PendingUploadJournal => {
  const entries = new Map<string, PendingUploadRecord>()
  return {
    put: async (accountName, attachment) => {
      entries.set(attachment.url, { url: attachment.url, accountName, attachment })
    },
    remove: async (urls) => {
      for (const url of urls) entries.delete(url)
    },
    list: async (accountName) =>
      Array.from(entries.values())
        .filter((rec) => rec.accountName === accountName)
        .map((rec) => rec.attachment),
  }
}

export const createIndexedDbJournal = (): PendingUploadJournal => {
  const fallback = createMemoryJournal()
  let dbPromise: Promise<IDBDatabase | null> | null = null

  const getDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null)
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'url' })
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
    put: async (accountName, attachment) => {
      await fallback.put(accountName, attachment)
      const db = await getDb()
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put({ url: attachment.url, accountName, attachment })
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },

    remove: async (urls) => {
      if (urls.length === 0) return
      await fallback.remove(urls)
      const db = await getDb()
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)
        for (const url of urls) store.delete(url)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },

    list: async (accountName) => {
      const db = await getDb()
      if (!db) return fallback.list(accountName)
      return new Promise<UploadAttachment[]>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const req = tx.objectStore(STORE_NAME).getAll()
        req.onsuccess = () => {
          const all = (req.result as PendingUploadRecord[] | undefined) ?? []
          resolve(
            all
              .filter((rec) => rec.accountName === accountName)
              .map((rec) => rec.attachment),
          )
        }
        req.onerror = () => {
          void fallback.list(accountName).then(resolve)
        }
      })
    },
  }
}
