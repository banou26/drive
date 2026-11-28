import type { Root, Segment, Snapshot } from '../domain/ops'

import { FORMAT_VERSION } from '../domain/ops'
import { hasExactly, isCovers, isFields, isId, isOps } from './validate'

export type DecodeError = 'corrupt' | 'unsupported'

type Fields = Record<string, unknown>

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

const pipe = async (bytes: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(transform)).arrayBuffer())

const json = (value: unknown) => encoder.encode(JSON.stringify(value))

const gzip = (value: unknown) => pipe(json(value), new CompressionStream('gzip'))

const parse = <T>(bytes: Uint8Array, fields: string[], check: (value: Fields) => boolean): T | DecodeError => {
  let value: unknown
  try {
    value = JSON.parse(decoder.decode(bytes))
  } catch {
    return 'corrupt'
  }
  if (!isFields(value) || !Number.isSafeInteger(value.v) || (value.v as number) < 1) return 'corrupt'
  if ((value.v as number) > FORMAT_VERSION) return 'unsupported'
  return hasExactly(value, ['v', ...fields]) && check(value) ? (value as T) : 'corrupt'
}

const gunzip = async <T>(bytes: Uint8Array, fields: string[], check: (value: Fields) => boolean): Promise<T | DecodeError> => {
  try {
    return parse<T>(await pipe(bytes, new DecompressionStream('gzip')), fields, check)
  } catch {
    return 'corrupt'
  }
}


export const gzipValue = (value: unknown) => gzip(value)

export const gunzipValue = <T>(bytes: Uint8Array, fields: string[], check: (value: Fields) => boolean): Promise<T | DecodeError> =>
  gunzip<T>(bytes, fields, check)

export const encodeRoot = (root: Root): Uint8Array => json(root)
export const encodeSegment = (segment: Segment): Promise<Uint8Array> => gzip(segment)
export const encodeSnapshot = (snapshot: Snapshot): Promise<Uint8Array> => gzip(snapshot)

export const decodeRoot = (bytes: Uint8Array): Root | DecodeError =>
  parse<Root>(bytes, ['libraryId'], value => isId(value.libraryId))

export const decodeSegment = (bytes: Uint8Array): Promise<Segment | DecodeError> =>
  gunzip<Segment>(bytes, ['ops'], value => isOps(value.ops))

export const decodeSnapshot = (bytes: Uint8Array): Promise<Snapshot | DecodeError> =>
  gunzip<Snapshot>(bytes, ['covers', 'ops'], value => isCovers(value.covers) && isOps(value.ops))
