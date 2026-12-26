import type { RawEntry, RawError } from '../raw'

/**
 * Every rejection of a page: a `RawError` code, `signed-out` when the service has no session, or `busy` when it serves
 * nobody just now or could not be reached, which says nothing about the item asked for.
 */
export type SiteCode = RawError['code'] | 'signed-out' | 'busy'

export type SiteError = Error & { code: SiteCode }

export const siteError = (code: SiteCode, message: string): SiteError => Object.assign(new Error(message), { code })

/** The sentinel a request rejects with when its page is lost; it never leaves the bridge. */
export const LOST = siteError('unavailable', 'The page in the frame was replaced.')

/** An `unavailable` that means the page itself is gone, so the session attaches a fresh one. */
export const pageLost = (message: string) => Object.assign(siteError('unavailable', message), { lost: true })

export const isPageLost = (error: unknown) => (error as { lost?: unknown } | null)?.lost === true

/**
 * A picture or a video of a photo service's library, as its listing tells it. Times are in ms and `zone` in minutes
 * east of UTC. `picture` is the address `picture` takes a size for. A video has `durationMs`, 0 when the service does
 * not say, and `live` marks a picture that carries a short video.
 */
export type PhotoItem = {
  key: string
  takenAt: number
  zone: number
  width: number
  height: number
  picture: string
  durationMs?: number
  live?: true
  favorite?: true
}

/** One page of a listing. `next` asks for the one after it and is `null` on the last; a page before it may be empty. */
export type PhotoPage = { items: PhotoItem[], next: string | null }

export type PhotoAlbum = { key: string, title: string, count: number, picture: string | null }

export type PhotoDetails = { key: string, name: string, size: number }

/**
 * What each operation takes and answers. `whoami` answers an id of the account that stays the same for good, the same
 * word for every account where it is not to be known, or '' when the service did not say, and then nothing is checked.
 * `open` answers no value: it starts a ranged read that each `pull` advances.
 * `removeFile` removes the newest file of `size` bytes at `path`, for good or into the service's own trash, and does
 * nothing when there is none. `move` and `moveFolder` keep the promises of `RawStore`, also when they are asked twice.
 * `begin` answers the service's upload handle, which `write`, `commit`, `abort` and `offset` name. With `createOnly` the
 * path was free a moment ago: a service that keeps several files of one name leaves another one that came since. `offset`
 * answers how many bytes the service holds for an upload, and rejects `not-found` once it no longer knows it. `ping`
 * answers at once, to tell a page that still runs the agent from one that was replaced.
 * An upload handle is all an agent has to go on after its page was replaced, so it carries whatever `offset`, `write`
 * and `commit` need: a fresh agent knows nothing of the one before it.
 * `locate` and `unlock` exist only on an agent whose provider has a `reader`: `locate` answers a reference to a file or
 * `null`, and `unlock` a reference to read instead when the first was refused. A reference must carry `size`, which is
 * Infinity for a file only ever read whole; an agent that has no others needs no `unlock`.
 * The reader agent knows one operation beside `ping`: `open` with an address in place of a path.
 * `timeline` to `picture` exist only on the agent of a photo service, whose paths are the keys of its items; it stores
 * nothing, so it has none of the operations that write.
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
  timeline: { args: [cursor: string | null], value: PhotoPage }
  albums: { args: [cursor: string | null], value: { albums: PhotoAlbum[], next: string | null } }
  album: { args: [key: string, cursor: string | null], value: PhotoPage }
  details: { args: [keys: string[]], value: PhotoDetails[] }
  picture: { args: [picture: string, width: number, height: number], value: Uint8Array }
}

export type SiteOp = keyof SiteOps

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
  | { id: number, type: 'chunk', data: Uint8Array }
  | { id: number, type: 'end' }

/** What Drive posts to the page with the port; the installer starts the agent on the port of the hello carrying its key. */
export type Hello = { type: 'drive-site-hello', key: string }
