import type { RawError } from '../raw'

import { fetch } from '@banou/ponyfill/fetch'

import { concat, createQueue } from '../../crypto/bytes'
import { rawError } from '../raw'

/** The most a store holds in memory for one object: a WebDAV stream put that cannot go through the disk, or a read from a host that ignores Range. */
export const MAX_BUFFERED = 256 * 1_048_576

export type Data = Blob | { size: number, stream: ReadableStream<Uint8Array> }

/** The signal of a request that is answered at once or not at all: a browser itself would wait for ever. */
export const brief = () => AbortSignal.timeout(60_000)

/** A browser fetch. A `TypeError` is the browser refusing the request (CORS, or no route), so it rejects `blocked`. */
export const send = async (url: string, init: RequestInit): Promise<Response> => {
  try {
    return await fetch(url, init)
  } catch (error) {
    if (init.signal?.aborted) throw init.signal.reason
    throw rawError(error instanceof TypeError ? 'blocked' : 'unavailable', `${init.method ?? 'GET'} ${url}: ${String(error)}`)
  }
}

type Upload = { method: string, headers: Record<string, string>, body: Blob, signal?: AbortSignal }

/**
 * Sends a body and tells how much of it has left, which `fetch` cannot. The answer comes without its body.
 * Where there is no `XMLHttpRequest`, nothing is told.
 */
export const sendBody = (url: string, init: Upload, onProgress?: (loaded: number) => void): Promise<Response> => {
  if (!onProgress || !globalThis.XMLHttpRequest) return send(url, init)
  const { method, headers, body, signal } = init
  return new Promise<number>((resolve, reject) => {
    signal?.throwIfAborted()
    const request = new XMLHttpRequest()
    const stop = () => request.abort()
    request.open(method, url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.upload.onprogress = ({ loaded }) => onProgress(loaded)
    request.onload = () => resolve(request.status)
    request.onerror = () => reject(rawError('blocked', `${method} ${url}: no answer`))
    request.onabort = () => reject(signal?.reason)
    request.onloadend = () => signal?.removeEventListener('abort', stop)
    signal?.addEventListener('abort', stop)
    request.send(body)
  }).then(status => new Response(null, { status }))
}

export const drain = (response: Response) => {
  void response.body?.cancel().catch(() => {})
}

/** The rejection a failed answer stands for. */
export const failure = (response: Response, action: string): RawError => {
  drain(response)
  const { status } = response
  const code = status === 401 || status === 403 ? 'denied' : status === 404 || status === 410 ? 'not-found' : 'unavailable'
  return rawError(code, `${action} answered ${status}`)
}

export const emptyStream = (): ReadableStream<Uint8Array> => new ReadableStream({ start: controller => controller.close() })

/** A stream that opens its source on the first read. */
export const lazyStream = (open: () => Promise<ReadableStream<Uint8Array>>): ReadableStream<Uint8Array> => {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  return new ReadableStream({
    pull: async controller => {
      reader ??= (await open()).getReader()
      const next = await reader.read()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: reason => reader?.cancel(reason),
  })
}

/** `length` bytes of `body` after the first `skip`; fewer rejects. */
const window = (body: ReadableStream<Uint8Array>, skip: number, length: number): ReadableStream<Uint8Array> => {
  const reader = body.getReader()
  let skipped = 0
  let sent = 0
  return new ReadableStream({
    pull: async controller => {
      while (sent < length) {
        const next = await reader.read()
        if (next.done) throw rawError('unavailable', 'The storage answered fewer bytes than asked for')
        const cut = Math.min(skip - skipped, next.value.byteLength)
        skipped += cut
        const chunk = next.value.subarray(cut, cut + length - sent)
        if (chunk.byteLength === 0) continue
        sent += chunk.byteLength
        return controller.enqueue(chunk)
      }
      controller.close()
      void reader.cancel().catch(() => {})
    },
    cancel: reason => reader.cancel(reason),
  })
}

/**
 * Bytes `start` to `end` of the answer to a GET that asked for them in `Range`. A 200 exactly as long as the range is
 * the range (rclone answers ranges so). A host that ignored Range and answered the whole object is read past `start`,
 * only for an object of at most `MAX_BUFFERED` bytes.
 */
export const rangeOf = (response: Response, start: number, end: number): ReadableStream<Uint8Array> => {
  if (!response.body) throw rawError('unavailable', 'The storage answered without a body')
  const length = Number(response.headers.get('content-length') ?? Number.NaN)
  const exact = length === end - start && !response.headers.has('content-encoding')
  if (response.status === 206 || exact) return window(response.body, 0, end - start)
  if (response.status !== 200 || !(length <= MAX_BUFFERED)) {
    drain(response)
    throw rawError('unavailable', 'The storage does not serve byte ranges, and the object is over 256 MiB')
  }
  return window(response.body, start, end - start)
}

/** Every byte of `data` in memory, at most `limit`; more rejects `too-large`, and a stream that is not `size` long rejects. */
export const collect = async (data: Data, limit: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
  if (data.size > limit) throw rawError('too-large', `An object over ${limit / 1_048_576} MiB cannot be held in memory here`)
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer())
  const reader = data.stream.getReader()
  const parts: Uint8Array[] = []
  let read = 0
  try {
    while (true) {
      const next = await reader.read()
      if (signal?.aborted) throw signal.reason
      if (next.done) break
      read += next.value.byteLength
      if (read > data.size) throw rawError('unavailable', 'The stream is longer than its size')
      parts.push(next.value)
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  }
  if (read !== data.size) throw rawError('unavailable', 'The stream is shorter than its size')
  return concat(parts)
}

/** Cuts `data` into parts of `size` bytes, the last shorter. `next` answers the next part, `null` after the last. */
export const partsOf = (data: Data, size: number) => {
  let offset = 0
  if (data instanceof Blob) {
    return {
      next: async (): Promise<Uint8Array<ArrayBuffer> | null> => {
        if (offset >= data.size) return null
        const part = new Uint8Array(await data.slice(offset, offset + size).arrayBuffer())
        offset += part.byteLength
        return part
      },
      cancel: () => {},
    }
  }
  const reader = data.stream.getReader()
  const queue = createQueue()
  let done = false
  const cancel = (reason?: unknown) => {
    void reader.cancel(reason).catch(() => {})
  }
  return {
    next: async (): Promise<Uint8Array<ArrayBuffer> | null> => {
      try {
        while (!done && queue.length() < size) {
          const next = await reader.read()
          if (next.done) done = true
          else queue.push(next.value)
        }
        if (offset + queue.length() > data.size) throw rawError('unavailable', 'The stream is longer than its size')
        if (done && offset + queue.length() < data.size) throw rawError('unavailable', 'The stream is shorter than its size')
      } catch (error) {
        cancel(error)
        throw error
      }
      if (queue.length() === 0) return null
      const part = queue.take(Math.min(size, queue.length()))
      offset += part.byteLength
      return part
    },
    cancel,
  }
}
