import type { Replica } from '../domain/types'

/** Ranged reads of one content's plaintext. `end` is exclusive. Every read is checked before its bytes are handed over. */
export type ByteSource = {
  size: number
  read: (start: number, end: number, signal?: AbortSignal) => ReadableStream<Uint8Array>
}

export type Stored = { replica: Replica, key: string }

export type StoredCopy = { locator: string, created: number, ready: boolean }

/**
 * One place bytes are kept. A backend never sees names or folders: it stores a content under a locator it chooses
 * and reads it back by that locator. Rejections carry a `PlatformErrorCode` in `code` where one applies.
 */
export type Backend = {
  id: string
  /** Stores one content, from a Blob or from a stream of exactly `size` bytes. A `key` given is the key used; absent, the backend makes one. */
  put: (data: Blob | { size: number, stream: ReadableStream<Uint8Array> }, options?: {
    key?: string
    signal?: AbortSignal
    onProgress?: (loaded: number) => void
  }) => Promise<Stored>
  open: (replica: Replica, key: string, signal?: AbortSignal) => Promise<ByteSource>
  /** Resolves for a copy already gone. */
  remove: (replica: Replica) => Promise<void>
  /** Every copy this app stored here, for removing the ones nothing references. */
  list: () => Promise<StoredCopy[]>
}
