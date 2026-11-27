import type { Link, Upload } from './bridge'
import type { SiteOp } from './protocol'

import { LOST, pageLost, siteError } from './protocol'

export const UPLOAD_CHUNK = 8 * 1_048_576

async function* chunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader()
  let buffer = new Uint8Array(UPLOAD_CHUNK)
  let filled = 0
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      let rest = next.value
      while (rest.byteLength > 0) {
        const take = Math.min(UPLOAD_CHUNK - filled, rest.byteLength)
        buffer.set(rest.subarray(0, take), filled)
        filled += take
        rest = rest.subarray(take)
        if (filled < UPLOAD_CHUNK) continue
        yield buffer
        buffer = new Uint8Array(UPLOAD_CHUNK)
        filled = 0
      }
    }
    if (filled > 0) yield buffer.slice(0, filled)
  } finally {
    void reader.cancel().catch(() => {})
  }
}

type Wire = {
  retried: <T>(run: (target: Link) => Promise<T>) => Promise<T>
  request: (target: Link, op: SiteOp, args: unknown[], transfer?: Transferable[]) => Promise<unknown>
}

/**
 * Sends the data in chunks of 8 MiB, one write at a time. After a lost page it asks the service how many bytes it holds
 * and goes on from there, keeping the chunk in flight to send again what the service did not take. When the service no
 * longer knows the upload, a Blob starts again from `begin` and a stream rejects.
 */
export const createUpload = ({ retried, request }: Wire): Upload => (path, data, { signal, onProgress } = {}) => {
  const fresh = () => chunks(data instanceof Blob ? data.stream() : data.stream)
  let source = fresh()
  let handle: string | null = null
  let acked = 0
  let pending: Uint8Array | null = null

  const resume = async (target: Link) => {
    if (handle === null) return
    const held = await (request(target, 'offset', [handle]) as Promise<number>).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code !== 'not-found') throw error
      return null
    })
    if (held === null) {
      if (!(data instanceof Blob)) throw pageLost('The service no longer knows this upload, and a stream cannot be sent again.')
      void source.return(undefined)
      source = fresh()
      handle = null
      acked = 0
      pending = null
      return
    }
    const ahead = held - acked
    if (ahead < 0 || ahead > (pending?.byteLength ?? 0)) throw pageLost('The service holds another part of this upload.')
    if (ahead === 0 || !pending) return
    acked = held
    pending = ahead === pending.byteLength ? null : pending.subarray(ahead)
    onProgress?.(acked)
  }

  const send = async (target: Link) => {
    await resume(target)
    handle ??= await request(target, 'begin', [path, data.size]) as string
    try {
      for (;;) {
        signal?.throwIfAborted()
        if (!pending) {
          const next = await source.next()
          if (next.done) break
          pending = next.value
        }
        if (acked + pending.byteLength > data.size) throw siteError('unavailable', 'The data is longer than its size.')
        const sending = pending.slice()
        await request(target, 'write', [handle, acked, sending], [sending.buffer])
        acked += pending.byteLength
        pending = null
        onProgress?.(acked)
      }
      if (acked !== data.size) throw siteError('unavailable', 'The data is shorter than its size.')
      await request(target, 'commit', [handle])
    } catch (error) {
      if (error !== LOST && handle !== null) void request(target, 'abort', [handle]).catch(() => {})
      throw error
    }
  }

  return retried(send).finally(() => void source.return(undefined))
}
