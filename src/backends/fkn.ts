import type { Platform, Quota } from '../platform/port'
import type { Backend, StoredCopy } from './port'

import { FKN_BACKEND } from '../domain/types'

const RECORD_BYTES = 1_048_576
const RECORD_OVERHEAD = 28

/** What an object of `size` bytes counts against the quota: 28 bytes per 1 MiB record, at least one record. */
export const sealedSize = (size: number): number =>
  size + RECORD_OVERHEAD * Math.max(1, Math.ceil(size / RECORD_BYTES))

// Kept free for the small writes that record deletions.
const RESERVE = 4 * 1_048_576

/** How many bytes objects may still take. */
export const roomIn = ({ remaining }: Quota): number => Math.max(0, remaining - RESERVE)

/** FKN object storage. The platform seals every object itself, so a replica here is always `encrypted`. */
export const createFknBackend = (objects: Platform['objects']): Backend => ({
  id: FKN_BACKEND,
  put: async (data, options = {}) => {
    const { key, signal, onProgress } = options
    const report = (progress: { loaded: number }) => onProgress?.(progress.loaded)
    const stored = data instanceof Blob
      ? await objects.put(data, { key, signal, onProgress: report })
      : await objects.put(data.stream, { key, size: data.size, signal, onProgress: report })
    return {
      replica: { backendId: FKN_BACKEND, locator: stored.url, encrypted: true, storedSize: sealedSize(stored.size) },
      key: stored.key,
    }
  },
  open: async (replica, key, signal) => {
    const blob = await objects.get(replica.locator, key, { signal })
    return { size: blob.size, read: (start, end) => blob.slice(start, end).stream() }
  },
  remove: replica => objects.delete(replica.locator),
  list: async () => {
    const copies: StoredCopy[] = []
    let cursor: string | undefined
    do {
      const page = await objects.list({ cursor })
      for (const object of page.objects) {
        copies.push({ locator: object.url, created: object.created, ready: object.status === 'ready' })
      }
      cursor = page.cursor
    } while (cursor !== undefined)
    return copies
  },
})
