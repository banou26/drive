import type { BackendConfig, Id, Media, Replica, Share, Stamp, StorageSettings, Thumbs } from './types'

/**
 * One write to one register. A register is `(e, id, g, k)`; the op with the greater stamp wins it.
 * `g: 'dead'` deletes the entity for good: every other register of it is dropped and later writes to it are ignored.
 * Ops are idempotent and commute, so any set of them folds to the same state in any order.
 * A node is visible once `born`, `name` and `parent` are all set (and `body` for a file); a content once `blob` is.
 * A backend's `config` holds its address and credentials: they live only in this sealed log and in memory.
 * A file's `share` holds when its link was made, and with it the content the link opens when that is a copy of its own, or
 * that the person chose to include places.
 * An album exists once `info` is set; an `item` is keyed by the file's id and holds when it was added.
 * A share exists once `info` is set and is written once; `ending` and `dead` are its only later changes.
 * An app may add files while `allow` holds when the person let it. `folder` outlives that, for when they let it again.
 * A batch that creates an entity carries all of them, and a batch is never split across segments.
 */
export type Op =
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'born', v: number }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'name', v: string }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'parent', v: Id | null }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'star', v: boolean }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'trash', v: number | null }
  | { s: Stamp, e: 'file', id: Id, g: 'body', v: { contentId: Id, modifiedAt: number } }
  | { s: Stamp, e: 'file', id: Id, g: 'share', v: number | { at: number, copy?: Id, places?: true } | null }
  | { s: Stamp, e: 'content', id: Id, g: 'blob', v: { size: number, mime: string, key: string, sha256?: string } }
  | { s: Stamp, e: 'content', id: Id, g: 'replica', k: string, v: Omit<Replica, 'backendId'> | null }
  | { s: Stamp, e: 'content', id: Id, g: 'omit', k: string, v: boolean }
  | { s: Stamp, e: 'content', id: Id, g: 'media', v: Media }
  | { s: Stamp, e: 'content', id: Id, g: 'thumbs', v: Thumbs | null }
  | { s: Stamp, e: 'album', id: Id, g: 'info', v: { name: string, createdAt: number } }
  | { s: Stamp, e: 'album', id: Id, g: 'cover', v: Id | null }
  | { s: Stamp, e: 'album', id: Id, g: 'item', k: Id, v: number | null }
  | { s: Stamp, e: 'share', id: Id, g: 'info', v: Omit<Share, 'id' | 'ending'> }
  | { s: Stamp, e: 'share', id: Id, g: 'ending', v: boolean }
  | { s: Stamp, e: 'app', id: Id, g: 'allow', v: number | null }
  | { s: Stamp, e: 'app', id: Id, g: 'folder', v: Id }
  | { s: Stamp, e: 'backend', id: Id, g: 'config', v: BackendConfig }
  | { s: Stamp, e: 'settings', id: typeof SETTINGS_ID, g: 'storage', v: StorageSettings }
  | { s: Stamp, e: 'folder' | 'file' | 'content' | 'backend' | 'album' | 'share', id: Id, g: 'dead', v: true }

export type Entity = Op['e']

/** The one `settings` entity. */
export const SETTINGS_ID = 'library'

type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** An op before the store stamps it. */
export type Draft = OmitEach<Op, 's'>

export const registerKey = (op: Pick<Op, 'e' | 'id' | 'g'> & { k?: string }): string =>
  `${op.e}\0${op.id}\0${op.g}\0${op.k ?? ''}`

export const entityKey = (op: Pick<Op, 'e' | 'id'>): string => `${op.e}\0${op.id}`

/**
 * `cloud.fs` layout. Every log and snapshot path is written once, with one content, and never changed.
 *   v2/root               { v, libraryId }
 *   v2/log/<writer>/<seq> one flushed batch of ops; <seq> is 8 decimal digits from 00000001, in order, no gaps
 *   v2/snap/<id>          gzip of { v, covers, ops }: at least the surviving op of every register up to `covers`,
 *                         where `covers[writer]` is the last <seq> of that writer it folds
 * There is no pointer to a current snapshot, because nothing here can be written conditionally. A reader loads every
 * snapshot listed. A file is deleted only by a reader that has loaded a snapshot making it redundant, see `dominates`.
 */
export const ROOT_PATH = 'v2/root'
export const LOG_PREFIX = 'v2/log/'
export const SNAP_PREFIX = 'v2/snap/'
export const FORMAT_VERSION = 1

export type Covers = Record<string, number>
export type Root = { v: number, libraryId: string }
export type Segment = { v: number, ops: Op[] }
export type Snapshot = { v: number, covers: Covers, ops: Op[] }

/**
 * Whether snapshot `a` makes snapshot `b` redundant: it covers at least as much for every writer, and on equal
 * covers the greater path wins. A strict order every device computes alike, so its greatest element is never deleted.
 */
export const dominates = (a: { path: string, covers: Covers }, b: { path: string, covers: Covers }): boolean => {
  const atLeast = Object.entries(b.covers).every(([writer, seq]) => (a.covers[writer] ?? 0) >= seq)
  if (!atLeast) return false
  const equal = Object.entries(a.covers).every(([writer, seq]) => (b.covers[writer] ?? 0) >= seq)
  return !equal || a.path > b.path
}

export const segmentPath = (writer: string, seq: number): string =>
  `${LOG_PREFIX}${writer}/${String(seq).padStart(8, '0')}`

export const parseSegmentPath = (path: string): { writer: string, seq: number } | null => {
  const match = /^v2\/log\/([A-Za-z0-9_-]{8,64})\/(\d{8})$/.exec(path)
  return match?.[1] && match[2] ? { writer: match[1], seq: Number(match[2]) } : null
}
