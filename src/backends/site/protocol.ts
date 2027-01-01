import type { RawEntry, RawError } from '../raw'

/** Every rejection the agent answers: a `RawError` code, or `signed-out` when the service has no session. */
export type SiteCode = RawError['code'] | 'signed-out'

export type SiteError = Error & { code: SiteCode }

export const siteError = (code: SiteCode, message: string): SiteError => Object.assign(new Error(message), { code })

/** The sentinel a request rejects with when its page is lost; it never leaves the bridge. */
export const LOST = siteError('unavailable', 'The page in the frame was replaced.')

/** An `unavailable` that means the page itself is gone, so the session attaches a fresh one. */
export const pageLost = (message: string) => Object.assign(siteError('unavailable', message), { lost: true })

export const isPageLost = (error: unknown) => (error as { lost?: unknown } | null)?.lost === true

/**
 * What each operation takes and answers. `open` answers no value: it starts a ranged read that each `pull` advances.
 * `removeFile` removes the newest file of `size` bytes at `path`, for good or into the service's own trash, and does
 * nothing when there is none. `move` and `moveFolder` keep the promises of `RawStore`, also when they are asked twice.
 * `begin` answers the service's upload handle, which `write`, `commit`, `abort` and `offset` name. With `createOnly` the
 * path was free a moment ago: a service that keeps several files of one name leaves another one that came since. `offset`
 * answers how many bytes the service holds for an upload, and rejects `not-found` once it no longer knows it. `ping`
 * answers at once, to tell a page that still runs the agent from one that was replaced.
 * An upload handle is all an agent has to go on after its page was replaced, so it carries whatever `offset`, `write`
 * and `commit` need: a fresh agent knows nothing of the one before it.
 * `locate` and `unlock` exist only on an agent whose provider has a `reader`: `locate` answers a reference to a file
 * (it must carry `size`) or `null`, and `unlock` answers a reference to read instead when the first was refused.
 * The reader agent knows one operation beside `ping`: `open` with an address in place of a path.
 */
export type SiteOps = {
  whoami: { args: [], value: string }
  size: { args: [path: string], value: number | null }
  remove: { args: [path: string], value: null }
  removeFile: { args: [path: string, size: number, forGood: boolean], value: null }
  copy: { args: [from: string, to: string, createOnly: boolean], value: null }
  move: { args: [from: string, to: string, size: number], value: null }
  moveFolder: { args: [from: string, to: string], value: null }
  list: { args: [prefix: string], value: RawEntry[] }
  open: { args: [path: string, start: number, end: number], value: never }
  begin: { args: [path: string, size: number, createOnly: boolean], value: string }
  write: { args: [upload: string, offset: number, data: Uint8Array], value: null }
  commit: { args: [upload: string], value: null }
  abort: { args: [upload: string], value: null }
  offset: { args: [upload: string], value: number }
  ping: { args: [], value: null }
  locate: { args: [path: string], value: { size: number } | null }
  unlock: { args: [reference: unknown], value: { size: number } }
}

export type SiteOp = keyof SiteOps

/** One renewal at a time per link. The agent learns only whether the service's page stayed on its origin. */
export type RefreshState = 'service' | 'other-origin' | 'unavailable' | 'denied'

/**
 * The messages on the port between Drive and the agent in the service's page.
 * Drive to agent: one operation, or for a stream that `open` started, `pull` (send one more chunk) or `cancel`.
 * Agent to Drive: the answer to an operation; for a stream, one `chunk` (at most 1 MiB, its buffer transferred) or
 * `end` per `pull`, or a failed answer that ends it.
 */
export type ToAgent = { id: number, op: SiteOp, args: unknown[] } | { id: number, type: 'pull' | 'cancel' }

export type FromAgent =
  | { id: number, ok: true, value: unknown }
  | { id: number, ok: false, code: SiteCode, message: string }
  | { id: number, type: 'progress', entries: RawEntry[] }
  | { id: number, type: 'chunk', data: Uint8Array }
  | { id: number, type: 'end' }

/** What Drive posts to the page with the port; the installer starts the agent on the port of the hello carrying its key. */
export type Hello = { type: 'drive-site-hello', key: string }
