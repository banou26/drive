export type PlatformErrorCode =
  | 'not-found'
  | 'not-connected'
  | 'locked'
  | 'retired'
  | 'account-changed'
  | 'invalid'
  | 'integrity'
  | 'denied'
  | 'quota'
  | 'object-cap'
  | 'rate'
  | 'unavailable'

/** Every rejection that leaves the port. `rate` is the hourly upload allowance, `object-cap` the stored object count. */
export type PlatformError = Error & { code: PlatformErrorCode }

export const platformError = (code: PlatformErrorCode, message: string): PlatformError =>
  Object.assign(new Error(message), { code })

export const errorCode = (error: unknown): PlatformErrorCode | null => {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && PLATFORM_ERROR_CODES.has(code as PlatformErrorCode)
    ? (code as PlatformErrorCode)
    : null
}

const PLATFORM_ERROR_CODES: ReadonlySet<PlatformErrorCode> = new Set([
  'not-found', 'not-connected', 'locked', 'retired', 'account-changed', 'invalid',
  'integrity', 'denied', 'quota', 'object-cap', 'rate', 'unavailable',
])

export type AccountInfo = {
  name: string
  image: string | null
  premium: boolean
  premiumUntil: number | null
}

export type FileEntry = {
  path: string
  size: number
  /** The service's stamp for the last committed write, an ISO string that moves on every write. */
  updatedAt: string
}

export type Quota = {
  usedBytes: number
  limitBytes: number
  remaining: number
}

export type StoredObject = {
  url: string
  size: number
  status: 'uploading' | 'ready'
  created: number
}

/** Ranged reads of one stored object's plaintext. Negative slice arguments count from the end, as `Blob.slice`. */
export type StoredBlob = {
  size: number
  stream: () => ReadableStream<Uint8Array>
  arrayBuffer: () => Promise<ArrayBuffer>
  slice: (start?: number, end?: number) => StoredBlob
}

export type PutOptions = {
  /** 43 characters of base64url. Absent, the platform mints one and answers it. */
  key?: string
  /** Required when `data` is a stream: the exact byte count it delivers. */
  size?: number
  signal?: AbortSignal
  onProgress?: (progress: { loaded: number, total: number }) => void
}

/**
 * The whole of what Drive asks of FKN, one member per `@fkn/lib` call, with no behaviour of its own.
 * `files` is `cloud.fs`: path-addressed, sealed under the account key, last writer wins, no compare-and-set.
 * `objects` is `storage.*`: one sealed object per put, addressed by url, opened by key, readable with no account.
 * `relay` is `cloud.fetch`.
 */
export type Platform = {
  account: {
    info: () => Promise<AccountInfo | null>
    login: () => Promise<boolean>
    logout: () => Promise<void>
    onChange: (callback: (change: { switched: boolean }) => void) => Promise<() => void>
  }
  files: {
    list: () => Promise<FileEntry[]>
    read: (path: string) => Promise<Uint8Array>
    write: (path: string, data: Uint8Array) => Promise<void>
    /** Resolves for a path already gone. */
    remove: (path: string) => Promise<void>
    quota: () => Promise<Quota>
    /** Asks the person to unlock their encrypted storage; `false` when they dismiss it. */
    unlock: () => Promise<boolean>
  }
  objects: {
    available: () => Promise<boolean>
    put: (data: Blob | ReadableStream<Uint8Array>, options?: PutOptions) => Promise<StoredObject & { key: string }>
    get: (url: string, key: string, options?: { signal?: AbortSignal }) => Promise<StoredBlob>
    list: (options?: { limit?: number, cursor?: string }) => Promise<{ objects: StoredObject[], cursor?: string }>
    /** Resolves for an object already gone. */
    delete: (url: string) => Promise<void>
  }
  /**
   * `cloud.fetch`: a GET made by the FKN relay, for a public host the browser cannot read itself. The relay sees
   * the whole request, so nothing that carries a lasting credential is ever sent through it.
   */
  relay: {
    fetch: (url: string, init?: { headers?: Record<string, string>, signal?: AbortSignal }) => Promise<Response>
  }
}
