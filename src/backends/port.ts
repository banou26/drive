import type { Replica } from '../domain/types'

/** Ranged reads of one content's plaintext. `end` is exclusive. Every read is checked before its bytes are handed over. */
export type ByteSource = {
  size: number
  read: (start: number, end: number, signal?: AbortSignal) => ReadableStream<Uint8Array>
}

export type Stored = { replica: Replica, key: string }

export type StoredCopy = { locator: string, created: number, ready: boolean }

export type CrawledObject = { path: string, size: number, modified: number }

/**
 * Where a readable copy belongs: the file's path in the tree, or a name with a tag beside it when that is taken, which
 * `taken` says beforehand. Every copy has a tag of its own, because only its path and size tell one from another. `tag` is
 * for one that is tried again.
 */
export type Place = { path: string, taken?: boolean, tag?: string }

/**
 * One place bytes are kept. A backend never sees names or folders: it stores a content under a locator it chooses
 * and reads it back by that locator. Rejections carry a `PlatformErrorCode` in `code` where one applies.
 */
export type Backend = {
  id: string
  /** Stores one content, from a Blob or from a stream of exactly `size` bytes. A `key` given is the key used; absent, the backend makes one. */
  put: (data: Blob | { size: number, stream: ReadableStream<Uint8Array> }, options?: {
    key?: string
    /** Used only by a backend that stores readable names. */
    place?: Place
    signal?: AbortSignal
    onProgress?: (loaded: number) => void
  }) => Promise<Stored>
  open: (replica: Replica, key: string, signal?: AbortSignal) => Promise<ByteSource>
  /**
   * Resolves for a copy already gone, but not in a folder on this device, which may be another one than that which has it.
   * The `sha256` of the content tells the copy from the person's own files there.
   */
  remove: (replica: Replica, sha256?: string) => Promise<void>
  /** Every copy this app stored here that it alone owns, for removing the ones nothing references. Empty for readable storage. */
  list: () => Promise<StoredCopy[]>
  /** Only on a backend that stores readable names: whether a copy already sits where `place` puts it. */
  inPlace?: (replica: Replica, place: Place) => boolean
  /** Only on such a backend: copies a copy to where `place` puts it and answers the new one. The caller removes the old. */
  move?: (replica: Replica, place: Place, sha256?: string) => Promise<Replica>
  /** Separate read and list access to unencrypted third-party files outside Drive's own managed objects. */
  crawl?: {
    list: () => Promise<CrawledObject[]>
    open: (path: string, size: number, signal?: AbortSignal) => Promise<ByteSource>
  }
}
