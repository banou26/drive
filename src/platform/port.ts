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
  | 'too-large'
  | 'rate'
  | 'unavailable'

/** Every rejection that leaves the port. `rate` is the hourly upload allowance, `object-cap` the stored object count, `too-large` the size of one file. */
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
  'integrity', 'denied', 'quota', 'object-cap', 'too-large', 'rate', 'unavailable',
])

export type AccountInfo = {
  /** What this app alone knows the account by, the same on every device. `null` when FKN does not know it now. */
  id: string | null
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

export type FrameJar = 'persistent' | 'native'

/** A page of another site held in a frame, after `attachFrame`. Calls reject once the frame is gone. */
export type AttachedPage = {
  backend: 'cloud' | 'extension'
  goto: (url: string, timeout?: number) => Promise<void>
  /**
   * Runs `run` in the page's own realm. A function is sent as its source, so it captures nothing; a string is run as an
   * expression and is not called, and a promise it gives is awaited. `arg` and the result are cloned. It has 30 s to settle.
   */
  evaluate: <R, A = undefined>(run: ((arg: A) => R | Promise<R>) | string, arg?: A) => Promise<R>
  /** Delivers a message to the page; `transfer` moves ports and buffers. */
  post: (message: unknown, targetOrigin: string, transfer?: Transferable[]) => Promise<void>
  onMessage: (listener: (event: { origin: string, data: unknown, ports: readonly MessagePort[] }) => void) => () => void
  /** A new document replaced the old one. The cloud reports its origin, other backends may give an empty string. */
  onDocument: (listener: (origin: string) => void) => () => void
  /** Asks the person to let Drive run code on this site. `false` when they decline. */
  allow: (reason: string) => Promise<boolean>
  close: () => void
}

/**
 * How a sign-in window ended. `authed` is the window showing the person signed in, after which it closed itself;
 * `closed` is the window ending before that, which the person may still have signed in through. Nothing opened for the
 * rest: `blocked` is the browser refusing the window, `unsupported` this browser or session not able to open one,
 * `not-ready` a click that came before the frame code had loaded (it is loading now, and the next click opens the
 * window), and `failed` anything else, including a consent the person refused.
 */
export type SignInOutcome = 'authed' | 'closed' | 'blocked' | 'unsupported' | 'not-ready' | 'failed'

/**
 * A sign-in to a service in a window. `id` names the service, `url` is its sign-in page, `domains` every host the
 * sign-in passes through, and `signedIn` a selector that matches only while the person is signed in. `with` names an
 * account system whose pages the platform knows its way around (dead ends it steers past for the person); without it
 * the window is only watched. `reason` is the one Drive's pages on `domains` call `allow` with after the sign-in.
 */
export type SignInRequest = { id: string, url: string, domains: string[], jar: FrameJar, signedIn: string, reason: string, with?: 'google' }

/**
 * How a Social share window ended: `sent` once a friend received the link. Nothing opened when `ok` is false: `invalid`
 * is a link that is not https, `blocked` a window the browser refused.
 */
export type SocialShare = { ok: true, sent: boolean } | { ok: false, reason: 'blocked' | 'invalid' }

/**
 * The whole of what Drive asks of FKN, one member per `@fkn/lib` call, with no behaviour of its own.
 * `files` is `cloud.fs`: path-addressed, sealed under the account key, last writer wins, no compare-and-set.
 * `objects` is `storage.*`: one sealed object per put, addressed by url, opened by key, readable with no account.
 * `relay` is `cloud.fetch`. `frames` is `attachFrame`. `packages` is `packages.mount`. `social` is `@banou/social`, which
 * runs on `@fkn/lib`.
 */
export type Platform = {
  /** A page the FKN extension keeps running while the browser is open. Only a press may start it. */
  background: {
    supported: () => boolean
    running: () => Promise<boolean>
    start: (reason: string) => Promise<'granted' | 'denied' | 'not-declared' | 'gesture-required' | 'unsupported'>
    stop: () => Promise<void>
  }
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
  /** `attachFrame`: another site's page in a frame or a window of this page, on FKN's jar or the person's own session. */
  frames: {
    /** Whether the FKN extension is on this page, which `native` needs. */
    extension: () => boolean
    /** Loads what `attach` and `signIn` need ahead of a click, so `signIn` can open its window on the click itself. */
    warm: () => void
    /**
     * `blank` starts the frame on an empty page presented at that url, with nothing loaded from the site: the page's
     * origin and cookies are the site's, at a fraction of the cost. The cloud only: `native` rejects it.
     * `onClose` is called once when the platform ended the attachment itself, as FKN replacing its own frame does, after
     * which every call on the page rejects. Passing it lets FKN do that while the page is up; without it FKN waits for
     * this tab to reload. The cloud only: the extension never calls it.
     */
    attach: (options: { iframe: HTMLIFrameElement, domains: string[], jar: FrameJar, blank?: string, onClose?: () => void }) => Promise<AttachedPage>
    /**
     * Opens a window on the service's sign-in page, watches it until the person is signed in there or it ends, and
     * closes it. Called first thing in a click handler, with nothing awaited before it, or the browser refuses the
     * window. It never rejects, and it runs no code on the sign-in pages. The window asks the person for everything at
     * once as it opens, so once they agreed `allow` asks nothing on the pages attached with the same `domains`.
     * `closed-early` means the window was gone before it connected, so there is no sign-in to check.
     */
    signIn: (request: SignInRequest) => Promise<SignInOutcome | 'closed-early'>
  }
  packages: {
    /**
     * Has this device hold a widget's newest release whole, so that `mount` can start it without a network.
     * Shows nothing and runs nothing of the widget. Rejects when the release cannot be prepared.
     */
    prepareWidget: (uri: string, options: {
      widget: string
      protocol: string
      signal?: AbortSignal
    }) => Promise<{ version: string }>
    /**
     * Runs the widget of another FKN app in `iframe`, a frame of this page, and connects to it. FKN may first ask the
     * person, over the page and for as long as they take. Rejects when it does not start or `signal` aborts.
     */
    mount: (uri: string, options: {
      iframe: HTMLIFrameElement
      widget: string
      protocol: string
      /** What the widget can call. */
      payload: unknown
      signal: AbortSignal
    }) => Promise<{ remote: unknown, port: MessagePort, closed: Promise<void> }>
  }
  /**
   * `shell.setIdle`: whether FKN Desktop may restart into an update while its window is hidden. After `true` it opens this
   * page again right away, and after `false` it waits. With nothing said it decides by itself, and opens no page.
   */
  setIdle: (idle?: boolean) => void
  social: {
    /**
     * Opens Social's share window on `url` (https, at most 2,048 characters) and waits for it to end; with `title` the
     * message shows as one card. Called first thing in a click handler, with nothing awaited before it, or the browser
     * refuses the window.
     */
    share: (url: string, title?: string) => Promise<SocialShare>
  }
}
