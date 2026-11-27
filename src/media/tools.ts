import type { Media } from '../domain/types'
import type { Thumb } from './thumb'

export type { Thumb }

/** The media work the rest of the app hands off. Every call can be cancelled; `close` ends what runs them. */
export type MediaTools = {
  /** Lowercase hex SHA-256 of the whole file. */
  hash: (file: Blob, signal?: AbortSignal) => Promise<string>
  describe: (file: Blob, modifiedAt: number, deviceZone: number, signal?: AbortSignal) => Promise<Media | null>
  thumb: (file: Blob, signal?: AbortSignal) => Promise<Thumb | null>
  /** A picture as a WebP whose long edge is at most `edge`, `null` when it cannot be decoded. */
  shrink: (file: Blob, edge?: number, quality?: number, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer> | null>
  /** A HEIF picture decoded to a JPEG, `null` when it cannot be decoded. */
  picture: (file: Blob, signal?: AbortSignal) => Promise<Blob | null>
  close: () => void
}

export type Request =
  | { id: number, op: 'hash' | 'thumb' | 'picture', file: Blob }
  | { id: number, op: 'describe', file: Blob, modifiedAt: number, deviceZone: number }
  | { id: number, op: 'shrink', file: Blob, edge: number, quality: number }
  | { id: number, op: 'cancel' }

export type Reply = { id: number, value: unknown } | { id: number, error: string }
