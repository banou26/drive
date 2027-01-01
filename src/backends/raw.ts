/** Every rejection of a `RawStore`. `exists` is a `createOnly` write that met an object; `blocked` see `RawStore`. */
export type RawError = Error & { code: 'exists' | 'not-found' | 'denied' | 'blocked' | 'too-large' | 'unavailable' }

export const rawError = (code: RawError['code'], message: string): RawError => Object.assign(new Error(message), { code })

export type RawEntry = { path: string, size: number, modified: number }

export type TestResult =
  | { ok: true }
  /** `blocked`: the host refuses this browser's request before it is made (CORS), which no credential fixes. */
  | { ok: false, reason: 'unreachable' | 'denied' | 'blocked' | 'read-only' }

/**
 * A path-addressed byte store: one S3 bucket prefix, one WebDAV collection or one local folder. It knows nothing of
 * encryption or of the library. Paths are relative, `/`-separated, and never start or end with `/`.
 * Rejections are `RawError`s; `blocked` means the browser was not allowed to make the request at all.
 */
export type RawStore = {
  /** Writes `size` bytes. With `createOnly` an existing object rejects `exists` and is left as it was. */
  put: (path: string, data: Blob | { size: number, stream: ReadableStream<Uint8Array> }, options?: {
    createOnly?: boolean
    signal?: AbortSignal
    onProgress?: (loaded: number) => void
  }) => Promise<void>
  /** Bytes `start` up to `end` exclusive. */
  read: (path: string, start: number, end: number, signal?: AbortSignal) => ReadableStream<Uint8Array>
  /** The object's size, `null` when there is none. */
  size: (path: string) => Promise<number | null>
  /** Resolves for an object already gone. */
  remove: (path: string) => Promise<void>
  /**
   * Only where the service has a trash of its own: removes the file of `size` bytes at `path`, and no other of its name,
   * for good or into that trash. Resolves when there is none of that size.
   */
  removeFile?: (path: string, size: number, forGood: boolean) => Promise<void>
  /** A copy made by the store itself where it can. With `createOnly` an existing target rejects `exists`. */
  copy: (from: string, to: string, options?: { createOnly?: boolean }) => Promise<void>
  /**
   * Moves the file of `size` bytes at `from` to `to`. Rejects `exists` when something is there, and `not-found` when none
   * of that size is at `from`, unless one lies at `to`: then an earlier move did it whose answer was lost.
   */
  move: (from: string, to: string, size: number) => Promise<void>
  /** Only where the service itself moves folders: the one at `from` with everything in it, by the same rules. */
  moveFolder?: (from: string, to: string) => Promise<void>
  list: (prefix: string, onProgress?: (entries: readonly RawEntry[]) => void) => Promise<RawEntry[]>
  /** Writes, reads back and removes a small probe object. */
  test: () => Promise<TestResult>
}
