import type { PutObjectInput, StoredReadable } from '../types'
import { TransportCorsError } from '../http-transport'

export const MAX_BUFFERED_ADAPTER_BYTES = 256 * 1024 * 1024

export const createObjectExistsError = (locator: string): Error =>
  Object.assign(new Error(`Destination object already exists: ${locator}`), { code: 'exists' })

export const isObjectExistsError = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === 'exists'

export type AdapterPutOptions = {
  contentType?: string
  createOnly?: boolean
  signal?: AbortSignal
  onProgress?: (progress: { loaded: number, total: number }) => void
}

export type AdapterTestResult = {
  ok: boolean
  canWrite: boolean
  via?: 'direct' | 'relay' | 'local'
  message: string
  corsHint?: string
}

/** Uniform object storage contract implemented by S3, WebDAV, and Local Folder adapters. */
export type RawStorageAdapter = {
  kind: 's3' | 'webdav' | 'local'
  putRaw: (locator: string, data: PutObjectInput, options?: AdapterPutOptions) => Promise<{ size: number }>
  getRaw: (locator: string, options?: { signal?: AbortSignal, expectedSize?: number }) => Promise<StoredReadable>
  deleteRaw: (locator: string) => Promise<void>
  exists: (locator: string) => Promise<boolean>
  copyRaw?: (fromLocator: string, toLocator: string, options?: { createOnly?: boolean }) => Promise<void>
  testConnection: () => Promise<AdapterTestResult>
}

export const joinLocator = (prefix: string | undefined, locator: string): string => {
  const cleanPrefix = (prefix ?? '').replace(/^\/+|\/+$/g, '')
  const cleanLocator = locator.replace(/^\/+/, '')
  if (!cleanPrefix) return cleanLocator
  if (!cleanLocator) return cleanPrefix
  return `${cleanPrefix}/${cleanLocator}`
}

export const readInputToBytes = async (
  data: PutObjectInput,
  signal?: AbortSignal,
  onProgress?: (progress: { loaded: number, total: number }) => void,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (signal?.aborted) throw signal.reason
  const declaredSize = data instanceof Blob ? data.size : data.size
  if (declaredSize > MAX_BUFFERED_ADAPTER_BYTES) {
    throw new Error('Object exceeds 256 MiB single-request upload limit for this adapter')
  }
  if (data instanceof Blob) {
    const buf = await data.arrayBuffer()
    if (signal?.aborted) throw signal.reason
    onProgress?.({ loaded: buf.byteLength, total: buf.byteLength })
    return new Uint8Array(buf)
  }

  const out = new Uint8Array(new ArrayBuffer(data.size))
  const reader = data.stream.getReader()
  let offset = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal?.aborted) throw signal.reason
      if (done) break
      if (value && value.byteLength > 0) {
        if (offset + value.byteLength > out.byteLength) {
          throw new Error('Upload stream exceeded declared size')
        }
        out.set(value, offset)
        offset += value.byteLength
        onProgress?.({ loaded: offset, total: data.size })
      }
    }
    if (offset !== out.byteLength) {
      throw new Error('Upload stream ended before declared size')
    }
    return out
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  }
}

export const forEachStreamPart = async (
  data: PutObjectInput,
  partSize: number,
  onPart: (part: Uint8Array<ArrayBuffer>, partNumber: number, offset: number, total: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<number> => {
  if (signal?.aborted) throw signal.reason
  const total = data instanceof Blob ? data.size : data.size
  if (data instanceof Blob) {
    if (total === 0) {
      await onPart(new Uint8Array(new ArrayBuffer(0)), 1, 0, 0)
      return 0
    }
    let partNum = 1
    for (let off = 0; off < total; off += partSize) {
      if (signal?.aborted) throw signal.reason
      const slice = new Uint8Array(await data.slice(off, Math.min(total, off + partSize)).arrayBuffer())
      await onPart(slice, partNum++, off + slice.byteLength, total)
    }
    return total
  }

  const reader = data.stream.getReader()
  let buf = new Uint8Array(0)
  let partNum = 1
  let totalRead = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (signal?.aborted) throw signal.reason
      if (value && value.byteLength > 0) {
        totalRead += value.byteLength
        if (totalRead > total) throw new Error('Upload stream exceeded declared size')
        const merged = new Uint8Array(buf.byteLength + value.byteLength)
        merged.set(buf, 0)
        merged.set(value, buf.byteLength)
        buf = merged
      }

      while (buf.byteLength >= partSize) {
        const part = new Uint8Array(new ArrayBuffer(partSize))
        part.set(buf.subarray(0, partSize))
        buf = buf.subarray(partSize)
        await onPart(part, partNum++, totalRead - buf.byteLength, total)
      }

      if (done) break
    }

    if (totalRead !== total) throw new Error('Upload stream ended before declared size')
    if (buf.byteLength > 0 || partNum === 1) {
      const part = new Uint8Array(new ArrayBuffer(buf.byteLength))
      part.set(buf)
      await onPart(part, partNum, totalRead, total)
    }
    return totalRead
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  }
}

const parseContentRange = (header: string | null): { start: number, end: number | null, total: number | null } | null => {
  if (!header) return null
  const star = /^bytes\s+\*\/(\d+)$/i.exec(header.trim())
  if (star && star[1]) {
    const total = Number(star[1])
    return Number.isSafeInteger(total) && total >= 0 ? { start: 0, end: null, total } : null
  }
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim())
  if (!m || !m[1] || !m[2] || !m[3]) return null
  const start = Number(m[1])
  const end = Number(m[2])
  const total = m[3] === '*' ? null : Number(m[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
  if (total !== null && (!Number.isSafeInteger(total) || total < 0)) return null
  return { start, end, total }
}

const readResponseCapped = async (
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> => {
  const clHeader = response.headers.get('content-length')
  if (clHeader) {
    const parsedLen = Number(clHeader)
    if (Number.isSafeInteger(parsedLen) && parsedLen > maxBytes) {
      void response.body?.cancel().catch(() => {})
      throw new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB browser buffer limit when Range requests are unsupported`)
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      throw new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB browser buffer limit when Range requests are unsupported`)
    }
    return buf
  }
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (signal?.aborted) throw signal.reason
      if (next.done) break
      if (next.value && next.value.byteLength > 0) {
        total += next.value.byteLength
        if (total > maxBytes) {
          throw new Error(`Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB browser buffer limit when Range requests are unsupported`)
        }
        parts.push(next.value)
      }
    }
    const out = new Uint8Array(new ArrayBuffer(total))
    let off = 0
    for (const part of parts) {
      out.set(part, off)
      off += part.byteLength
    }
    return out
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  }
}

const isNotFoundStatus = (status: number): boolean => status === 404 || status === 410

const throwHttpError = (status: number, action: string): never => {
  if (isNotFoundStatus(status)) {
    throw Object.assign(new Error(`${action} failed: object not found (${status})`), { code: 'not-found', status })
  }
  if (status === 401 || status === 403) {
    throw Object.assign(new Error(`${action} failed: authentication or access denied (${status})`), { code: 'denied', status })
  }
  throw Object.assign(new Error(`${action} failed with HTTP ${status}`), { code: 'http-error', status })
}

/**
 * Build a StoredReadable backed by HTTP Range GETs (probing via Range 0-0 when size is unknown
 * so reads also work through FKN relay fallback without requiring HEAD).
 */
export const createRangedHttpReadable = async (options: {
  fetchRange: (rangeHeader?: string, signal?: AbortSignal) => Promise<Response>
  expectedSize?: number
  signal?: AbortSignal
}): Promise<StoredReadable> => {
  const { fetchRange, expectedSize, signal } = options
  if (signal?.aborted) throw signal.reason

  let resolvedSize = expectedSize
  let cachedFullPromise: Promise<Uint8Array<ArrayBuffer>> | null = null

  if (resolvedSize === undefined) {
    const probe = await fetchRange('bytes=0-0', signal)
    if (probe.status === 206) {
      void probe.body?.cancel().catch(() => {})
      const range = parseContentRange(probe.headers.get('content-range'))
      if (!range || range.total === null || range.start !== 0) {
        throw new Error('Storage response missing valid Content-Range total size')
      }
      resolvedSize = range.total
    } else if (probe.status === 416) {
      void probe.body?.cancel().catch(() => {})
      const range = parseContentRange(probe.headers.get('content-range'))
      resolvedSize = range?.total ?? 0
    } else if (probe.ok) {
      const clHeader = probe.headers.get('content-length')
      const parsedLen = clHeader ? Number(clHeader) : NaN
      const buf = await readResponseCapped(probe, MAX_BUFFERED_ADAPTER_BYTES, signal)
      resolvedSize = Number.isSafeInteger(parsedLen) && buf.byteLength === parsedLen ? parsedLen : buf.byteLength
      cachedFullPromise = Promise.resolve(buf)
    } else {
      void probe.body?.cancel().catch(() => {})
      throwHttpError(probe.status, 'Read object')
    }
  }

  if (resolvedSize === undefined) {
    throw new Error('Unable to determine remote object size')
  }
  const totalSize = resolvedSize

  const cacheFullFromPromise = (loader: Promise<Uint8Array<ArrayBuffer>>): Promise<Uint8Array<ArrayBuffer>> => {
    const tracked = loader.catch((error) => {
      if (cachedFullPromise === tracked) cachedFullPromise = null
      throw error
    })
    cachedFullPromise = tracked
    return tracked
  }

  const getFullBuffered = (): Promise<Uint8Array<ArrayBuffer>> => {
    if (cachedFullPromise) return cachedFullPromise
    return cacheFullFromPromise((async () => {
      const res = await fetchRange(undefined, signal)
      if (!res.ok) {
        void res.body?.cancel().catch(() => {})
        throwHttpError(res.status, 'Read object')
      }
      return readResponseCapped(res, MAX_BUFFERED_ADAPTER_BYTES, signal)
    })())
  }

  const makeSlice = (start = 0, end = totalSize): StoredReadable => {
    const s = start < 0 ? Math.max(0, totalSize + start) : Math.min(totalSize, start)
    const e = end < 0 ? Math.max(0, totalSize + end) : Math.min(totalSize, end)
    const len = Math.max(0, e - s)

    if (len === 0) {
      return {
        size: 0,
        stream: () => new ReadableStream<Uint8Array>({ start(c) { c.close() } }),
        arrayBuffer: async () => new ArrayBuffer(0),
        slice: () => makeSlice(s, s),
      }
    }

    const fetchSliceResponse = async (): Promise<{ stream?: ReadableStream<Uint8Array>, bytes?: Uint8Array<ArrayBuffer> }> => {
      if (signal?.aborted) throw signal.reason
      if (cachedFullPromise) {
        const all = await cachedFullPromise
        const sliced = new Uint8Array(new ArrayBuffer(len))
        sliced.set(all.subarray(s, e))
        return { bytes: sliced }
      }

      const isFullRead = s === 0 && e === totalSize
      const res = await fetchRange(isFullRead ? undefined : `bytes=${s}-${e - 1}`, signal)
      if (res.status === 416 && len === 0) {
        void res.body?.cancel().catch(() => {})
        return { bytes: new Uint8Array(new ArrayBuffer(0)) }
      }
      if (!res.ok && res.status !== 206) {
        void res.body?.cancel().catch(() => {})
        throwHttpError(res.status, 'Read object')
      }
      if (!isFullRead && res.status === 200) {
        // Server ignored Range header: buffer once (within browser memory cap) and return requested window.
        const full = await cacheFullFromPromise(readResponseCapped(res, MAX_BUFFERED_ADAPTER_BYTES, signal))
        const sliced = new Uint8Array(new ArrayBuffer(len))
        sliced.set(full.subarray(s, e))
        return { bytes: sliced }
      }
      if (!isFullRead && res.status === 206) {
        const rangeHeader = res.headers.get('content-range')
        if (rangeHeader) {
          const parsedRange = parseContentRange(rangeHeader)
          if (!parsedRange || parsedRange.start !== s) {
            void res.body?.cancel().catch(() => {})
            throw new Error(`Storage server returned unexpected Content-Range (${rangeHeader}) for offset ${s}`)
          }
        }
      }
      if (res.body) return { stream: res.body }
      return { bytes: new Uint8Array(await res.arrayBuffer()) }
    }

    return {
      size: len,
      stream: () => {
        let delegate: ReadableStreamDefaultReader<Uint8Array> | null = null
        let emitted = false
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (signal?.aborted) {
              controller.error(signal.reason)
              return
            }
            try {
              if (!delegate && !emitted) {
                const res = await fetchSliceResponse()
                if (res.bytes !== undefined) {
                  emitted = true
                  if (res.bytes.byteLength > 0) controller.enqueue(res.bytes)
                  controller.close()
                  return
                }
                if (res.stream) delegate = res.stream.getReader()
              }
              if (!delegate) {
                controller.close()
                return
              }
              const next = await delegate.read()
              if (signal?.aborted) throw signal.reason
              if (next.done) {
                controller.close()
                return
              }
              if (next.value && next.value.byteLength > 0) controller.enqueue(next.value)
            } catch (error) {
              await delegate?.cancel(error).catch(() => {})
              controller.error(error)
            }
          },
          cancel(reason) {
            void delegate?.cancel(reason).catch(() => {})
          },
        })
      },
      arrayBuffer: async () => {
        if (cachedFullPromise) {
          const all = await cachedFullPromise
          const sliced = new Uint8Array(new ArrayBuffer(len))
          sliced.set(all.subarray(s, e))
          return sliced.buffer
        }
        if (s === 0 && e === totalSize) {
          const all = await getFullBuffered()
          return all.buffer
        }
        const res = await fetchSliceResponse()
        if (res.bytes) return res.bytes.buffer
        const reader = res.stream?.getReader()
        if (!reader) return new ArrayBuffer(0)
        const parts: Uint8Array[] = []
        let total = 0
        while (true) {
          const next = await reader.read()
          if (signal?.aborted) throw signal.reason
          if (next.done) break
          if (next.value && next.value.byteLength > 0) {
            parts.push(next.value)
            total += next.value.byteLength
          }
        }
        const out = new Uint8Array(new ArrayBuffer(total))
        let off = 0
        for (const p of parts) {
          out.set(p, off)
          off += p.byteLength
        }
        return out.buffer
      },
      slice: (subStart = 0, subEnd = len) => {
        const ss = subStart < 0 ? Math.max(0, len + subStart) : Math.min(len, subStart)
        const se = subEnd < 0 ? Math.max(0, len + subEnd) : Math.min(len, subEnd)
        return makeSlice(s + ss, Math.max(s + ss, s + se))
      },
    }
  }

  return makeSlice(0, totalSize)
}

export const formatCorsHint = (error: unknown, kind: 's3' | 'webdav'): string | undefined => {
  if (!(error instanceof TransportCorsError)) return undefined
  if (kind === 's3') {
    return 'Allow origin PUT, GET, POST, DELETE, HEAD methods and expose ETag in bucket CORS settings.'
  }
  return 'Allow origin GET, PUT, DELETE, MKCOL, COPY, PROPFIND and Authorization header in WebDAV CORS settings.'
}
