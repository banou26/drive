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

export const isStorageQuotaError = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'quota'

export const isStorageTooManyError = (error: unknown): error is Error =>
  error instanceof Error && (error as { code?: unknown }).code === 'too-many'

export const isHourlyRateLimitError = (error: unknown, existingObjectCount: number): boolean => {
  if (!isStorageTooManyError(error)) return false
  if (error.message.toLowerCase().includes('this hour')) return true
  return existingObjectCount < 10_000
}

export const isStorageConflictError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as { code?: unknown }).code
  return code === 'FKN_STORAGE_CONFLICT' || error.message.includes('Concurrent update')
}

export const createFknBackend = (): DriveBackend => {
  const readIndexOnce = async (): Promise<{ bytes: Uint8Array, updatedAt: string | null }> => {
    const listEntries = await cloudFs.list().catch(() => [])
    const updatedAt = listEntries.find((entry) => entry.path === INDEX_PATH)?.updatedAt ?? null
    const sealed = await cloudFs.readFileSealed(INDEX_PATH)
    return { bytes: sealed.data, updatedAt }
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
          const entries = await cloudFs.list().catch(() => [])
          const updatedAt = entries.find((entry) => entry.path === INDEX_PATH)?.updatedAt ?? null
          return { updatedAt }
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
      const result = await storage.put(data, {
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

export const createDefaultBackend = async (): Promise<DriveBackend> => {
  if (import.meta.env.VITE_DRIVE_MOCK === '1') {
    const { createMockBackend } = await import('./mock-backend')
    return createMockBackend({ persist: true, exposeGlobal: true })
  }
  return createFknBackend()
}
