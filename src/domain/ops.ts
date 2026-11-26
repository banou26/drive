import type { Id, Replica, Stamp } from './types'

/**
 * One write to one register. A register is `(e, id, g, k)`; the op with the greater stamp wins it.
 * `g: 'dead'` deletes the entity for good: every other register of it is dropped and later writes to it are ignored.
 * Ops are idempotent and commute, so any set of them folds to the same state in any order.
 * A node is visible once `born`, `name` and `parent` are all set (and `body` for a file); a content once `blob` is.
 * A batch that creates an entity carries all of them, and a batch is never split across segments.
 */
export type Op =
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'born', v: number }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'name', v: string }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'parent', v: Id | null }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'star', v: boolean }
  | { s: Stamp, e: 'folder' | 'file', id: Id, g: 'trash', v: number | null }
  | { s: Stamp, e: 'file', id: Id, g: 'body', v: { contentId: Id, modifiedAt: number } }
  | { s: Stamp, e: 'file', id: Id, g: 'share', v: number | null }
  | { s: Stamp, e: 'content', id: Id, g: 'blob', v: { size: number, mime: string, key: string, sha256?: string } }
  | { s: Stamp, e: 'content', id: Id, g: 'replica', k: string, v: Omit<Replica, 'backendId'> | null }
  | { s: Stamp, e: 'folder' | 'file' | 'content', id: Id, g: 'dead', v: true }

export type Entity = Op['e']

type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** An op before the store stamps it. */
export type Draft = OmitEach<Op, 's'>

export const registerKey = (op: Pick<Op, 'e' | 'id' | 'g'> & { k?: string }): string =>
  `${op.e}\0${op.id}\0${op.g}\0${op.k ?? ''}`

export const entityKey = (op: Pick<Op, 'e' | 'id'>): string => `${op.e}\0${op.id}`

/**
 * `cloud.fs` layout. Every path but `HEAD_PATH` is written once by one writer and never rewritten.
 *   v2/root               { v, libraryId }
 *   v2/log/<writer>/<seq> one flushed batch of ops; <seq> is 8 decimal digits from 00000001, in order, no gaps
 *   v2/snap/<id>          gzip of { v, covers, ops }: the surviving op of every register up to `covers`
 *   v2/head               { v, snapshot, covers }: `covers[writer]` is the last <seq> of that writer the snapshot folds
 */
export const ROOT_PATH = 'v2/root'
export const HEAD_PATH = 'v2/head'
export const LOG_PREFIX = 'v2/log/'
export const SNAP_PREFIX = 'v2/snap/'
export const FORMAT_VERSION = 1

export type Covers = Record<string, number>
export type Root = { v: number, libraryId: string }
export type Head = { v: number, snapshot: string, covers: Covers }
export type Segment = { v: number, ops: Op[] }
export type Snapshot = { v: number, covers: Covers, ops: Op[] }

export const segmentPath = (writer: string, seq: number): string =>
  `${LOG_PREFIX}${writer}/${String(seq).padStart(8, '0')}`

export const parseSegmentPath = (path: string): { writer: string, seq: number } | null => {
  const match = /^v2\/log\/([A-Za-z0-9_-]{8,64})\/(\d{8})$/.exec(path)
  return match?.[1] && match[2] ? { writer: match[1], seq: Number(match[2]) } : null
}
