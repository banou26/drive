// Note: @fkn/lib/node-fs externalizes Node `buffer` to an empty stub in Vite browser builds.
// Always use cloudFs.readFileSealed and Uint8Array writes; never call readFile() or string writeFile().
import * as account from '@fkn/lib/account'
import * as cloudFs from '@fkn/lib/cloud/fs'
import * as storage from '@fkn/lib/storage'

import { decodeIndex, INDEX_PATH, isIndexCodecError, isRetiredKeyError } from './index-codec'
import type { AccountProfile, DriveBackend, IndexReadResult, QuotaInfo, StoredObjectInfo, StoredReadable } from './types'

const ACCOUNT_READ_TIMEOUT_MS = 4_000
const DISCONNECT_TIMEOUT_MS = 8_000

const bounded = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise.finally(() => { if (timer) clearTimeout(timer) }),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms)
    }),
  ])
}

const isLockedError = (error: unknown): boolean =>
  error instanceof cloudFs.StorageLockedError
  || (error instanceof Error && (error.message.includes('fkn:e2e-locked') || error.message.includes('storage locked')))

export const createFknBackend = (): DriveBackend => {
  const readIndexOnce = async (): Promise<{ bytes: Uint8Array, updatedAt: string | null }> => {
    const sealed = await cloudFs.readFileSealed(INDEX_PATH)
    return { bytes: sealed.data, updatedAt: null }
  }

  return {
    accountInfo: async (): Promise<AccountProfile | null> => {
      const info = await bounded(account.info().catch(() => null), ACCOUNT_READ_TIMEOUT_MS, null)
      if (!info) return null
      return {
        name: info.name,
        image: info.image,
        premium: info.premium,
        premiumUntil: info.premiumUntil,
      }
    },

    login: () => account.login(),

    logout: async () => {
      await bounded(account.logout().catch(() => {}), DISCONNECT_TIMEOUT_MS, undefined)
    },

    onAccountChange: (callback) =>
      account.onChange((change) => callback(change.switched)),

    readIndex: async (): Promise<IndexReadResult> => {
      let attempt = 0
      while (true) {
        try {
          const { bytes, updatedAt } = await readIndexOnce()
          return { status: 'ok', index: decodeIndex(bytes), updatedAt }
        } catch (error) {
          if (cloudFs.isNotFound(error)) return { status: 'missing' }
          if (isLockedError(error)) {
            if (attempt === 0) {
              attempt++
              const unlocked = await cloudFs.unlock().catch(() => false)
              if (unlocked) continue
            }
            return { status: 'locked' }
          }
          if (isRetiredKeyError(error)) {
            return { status: 'retired', message: error instanceof Error ? error.message : 'Encryption key retired' }
          }
          if (isIndexCodecError(error)) {
            return { status: 'corrupt', message: error.message }
          }
          return {
            status: 'unreachable',
            message: error instanceof Error ? error.message : 'Unable to reach FKN storage',
          }
        }
      }
    },

    writeIndex: async (bytes: Uint8Array, _ifUpdatedAt?: string | null): Promise<{ updatedAt: string | null }> => {
      let attempt = 0
      while (true) {
        try {
          await cloudFs.promises.writeFile(INDEX_PATH, bytes, { contentType: 'application/octet-stream' })
          return { updatedAt: null }
        } catch (error) {
          if (isLockedError(error) && attempt === 0) {
            attempt++
            const unlocked = await cloudFs.unlock().catch(() => false)
            if (unlocked) continue
          }
          throw error
        }
      }
    },

    removeIndex: async () => {
      try {
        await cloudFs.promises.unlink(INDEX_PATH)
      } catch (error) {
        if (!cloudFs.isNotFound(error)) throw error
      }
    },

    quota: async (): Promise<QuotaInfo | null> =>
      cloudFs.quota().catch(() => null),

    putObject: async (data, options) => {
      const result = data instanceof Blob
        ? await storage.put(data, {
            key: options?.key,
            signal: options?.signal,
            onProgress: options?.onProgress,
          })
        : await storage.put(data.stream, {
            size: data.size,
            key: options?.key,
            signal: options?.signal,
            onProgress: options?.onProgress,
          })
      return {
        url: result.url,
        size: result.size,
        status: result.status,
        created: result.created,
        key: result.key,
      }
    },

    getObject: async (url, key, options): Promise<StoredReadable> => {
      const blob = await storage.get(url, key, { signal: options?.signal })
      return {
        size: blob.size,
        stream: () => blob.stream(),
        arrayBuffer: () => blob.arrayBuffer(),
        slice: (start, end) => blob.slice(start, end),
      }
    },

    listObjects: async (): Promise<StoredObjectInfo[]> => {
      const all: StoredObjectInfo[] = []
      let cursor: string | undefined
      while (true) {
        const page = await storage.list({ limit: 1000, cursor })
        all.push(...page.objects)
        if (!page.cursor) break
        cursor = page.cursor
      }
      return all
    },

    deleteObject: (url) => storage.delete(url),

    storageAvailable: () => storage.available(),
  }
}
