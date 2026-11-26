// Note: @fkn/lib/node-fs externalizes Node `buffer` to an empty stub in Vite browser builds.
// Always use cloudFs.readFileSealed and Uint8Array writes; never call readFile() or string writeFile().
import * as account from '@fkn/lib/account'
import { fetch as cloudFetch } from '@fkn/lib/cloud/fetch'
import * as cloudFs from '@fkn/lib/cloud/fs'
import * as storage from '@fkn/lib/storage'

import { BACKENDS_PATH, decodeBackendsConfig, isBackendsCodecError } from './backends-codec'
import { decodeIndex, INDEX_PATH, isIndexCodecError, isRetiredKeyError } from './index-codec'
import type {
  AccountProfile,
  BackendsReadResult,
  DriveBackend,
  IndexReadResult,
  QuotaInfo,
  StoredObjectInfo,
  StoredReadable,
} from './types'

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
  const readSealedWithUnlock = async <T>(
    path: string,
    decode: (bytes: Uint8Array) => T,
    isCodecError: (err: unknown) => boolean,
    corruptFallback: string,
  ): Promise<
    | { status: 'ok', value: T }
    | { status: 'missing' }
    | { status: 'locked' }
    | { status: 'retired', message: string }
    | { status: 'corrupt', message: string }
    | { status: 'unreachable', message: string }
  > => {
    let attempt = 0
    while (true) {
      try {
        const sealed = await cloudFs.readFileSealed(path)
        return { status: 'ok', value: decode(sealed.data) }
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
        if (isCodecError(error)) {
          return { status: 'corrupt', message: error instanceof Error ? error.message : corruptFallback }
        }
        return {
          status: 'unreachable',
          message: error instanceof Error ? error.message : 'Unable to reach FKN storage',
        }
      }
    }
  }

  const writeSealedWithUnlock = async (path: string, bytes: Uint8Array): Promise<void> => {
    let attempt = 0
    while (true) {
      try {
        await cloudFs.promises.writeFile(path, bytes, { contentType: 'application/octet-stream' })
        return
      } catch (error) {
        if (isLockedError(error) && attempt === 0) {
          attempt++
          const unlocked = await cloudFs.unlock().catch(() => false)
          if (unlocked) continue
        }
        throw error
      }
    }
  }

  const removeIfPresent = async (path: string): Promise<void> => {
    try {
      await cloudFs.promises.unlink(path)
    } catch (error) {
      if (!cloudFs.isNotFound(error)) throw error
    }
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
      const res = await readSealedWithUnlock(INDEX_PATH, decodeIndex, isIndexCodecError, 'Drive index is invalid')
      if (res.status === 'ok') return { status: 'ok', index: res.value, updatedAt: null }
      return res
    },

    writeIndex: async (bytes: Uint8Array, _ifUpdatedAt?: string | null): Promise<{ updatedAt: string | null }> => {
      await writeSealedWithUnlock(INDEX_PATH, bytes)
      return { updatedAt: null }
    },

    removeIndex: () => removeIfPresent(INDEX_PATH),

    readBackendsConfig: async (): Promise<BackendsReadResult> => {
      const res = await readSealedWithUnlock(
        BACKENDS_PATH,
        decodeBackendsConfig,
        isBackendsCodecError,
        'Storage backends config is invalid',
      )
      if (res.status === 'ok') return { status: 'ok', config: res.value }
      return res
    },

    writeBackendsConfig: (bytes: Uint8Array) => writeSealedWithUnlock(BACKENDS_PATH, bytes),

    removeBackendsConfig: () => removeIfPresent(BACKENDS_PATH),

    relayFetch: (input, init) => cloudFetch(input, init),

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
