import type { Link, Upload } from './bridge'
import type { SiteOp } from './protocol'

import { LOST, pageLost, siteError } from './protocol'

export const UPLOAD_CHUNK = 8 * 1_048_576

async function* chunks(stream: ReadableStream<Uint8Array>, chunkSize: number): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader()
  let buffer = new Uint8Array(chunkSize)
  let filled = 0
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      let rest = next.value
      while (rest.byteLength > 0) {
        const take = Math.min(chunkSize - filled, rest.byteLength)
        buffer.set(rest.subarray(0, take), filled)
        filled += take
        rest = rest.subarray(take)
        if (filled < chunkSize) continue
        yield buffer
        buffer = new Uint8Array(chunkSize)
        filled = 0
      }
    }
    if (filled > 0) yield buffer.slice(0, filled)
  } finally {
    void reader.cancel().catch(() => {})
  }
}

type Wire = {
  chunkSize?: number
  retried: <T>(run: (target: Link) => Promise<T>) => Promise<T>
  request: (target: Link, op: SiteOp, args: unknown[], transfer?: Transferable[]) => Promise<unknown>
}

/**
 * Sends the data in chunks of `chunkSize` (8 MiB by default), one write at a time. After a lost page it asks the service how many bytes it holds
 * and goes on from there, keeping the chunk in flight to send again what the service did not take; a write refused
 * after that asks once more, since the lost page's own write may have landed late. When the service no longer knows the
 * upload, every byte was acknowledged and a file of the upload's size is at `path`, its commit landed; otherwise a Blob starts again from `begin` and
 * a stream rejects.
 */
export const createUpload = ({ chunkSize = UPLOAD_CHUNK, retried, request }: Wire): Upload => (path, data, { createOnly = false, signal, onProgress } = {}) => {
  const fresh = () => chunks(data instanceof Blob ? data.stream() : data.stream, chunkSize)
  let source = fresh()
  let handle: string | null = null
  let acked = 0
  let pending: Uint8Array | null = null
  let resumed = false
  let rechecked = false
  let done = false

  const adopt = (held: number) => {
    const ahead = held - acked
    if (ahead < 0 || ahead > (pending?.byteLength ?? 0)) throw pageLost('The service holds another part of this upload.')
    if (ahead === 0 || !pending) return
    acked = held
    pending = ahead === pending.byteLength ? null : pending.subarray(ahead)
    onProgress?.(acked)
  }

  const resume = async (target: Link) => {
    if (handle === null) return
    const held = await (request(target, 'offset', [handle]) as Promise<number>).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code !== 'not-found') throw error
      return null
    })
    if (held !== null) {
      resumed = true
      return adopt(held)
    }
    if (acked === data.size && await request(target, 'size', [path]) === data.size) {
      done = true
      return
    }
    if (!(data instanceof Blob)) throw pageLost('The service no longer knows this upload, and a stream cannot be sent again.')
    void source.return(undefined)
    source = fresh()
    handle = null
    acked = 0
    pending = null
  }

  const write = async (target: Link, upload: string, chunk: Uint8Array) => {
    const sending = chunk.slice()
    try {
      await request(target, 'write', [upload, acked, sending], [sending.buffer])
    } catch (error) {
      if (error === LOST || !resumed || rechecked) throw error
      rechecked = true
      adopt(await request(target, 'offset', [upload]) as number)
      return
    }
    acked += chunk.byteLength
    pending = null
    onProgress?.(acked)
  }

  const send = async (target: Link) => {
    await resume(target)
    if (done) return
    handle ??= await request(target, 'begin', [path, data.size, createOnly]) as string
    try {
      for (;;) {
        signal?.throwIfAborted()
        if (!pending) {
          const next = await source.next()
          if (next.done) break
          pending = next.value
        }
        if (acked + pending.byteLength > data.size) throw siteError('unavailable', 'The data is longer than its size.')
        await write(target, handle, pending)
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
