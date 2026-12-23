import type { S3Config } from '../../domain/types'
import type { Platform } from '../../platform/port'
import type { RawEntry, RawStore } from '../raw'
import type { Data } from './http'

import { rawError } from '../raw'
import { createRelayRead } from '../relay-read'
import { brief, collect, drain, emptyStream, failure, lazyStream, partsOf, rangeOf, send } from './http'
import { moveByCopy } from './move'
import { probe } from './probe'
import { EMPTY_SHA256, encodeKey, presignGet, sha256Hex, signRequest } from './sigv4'
import { escapeXml, xmlAll, xmlText } from './xml'

const PART_SIZE = 16 * 1_048_576
const IN_FLIGHT = 3
const ATTEMPTS = 3
const COPY_LIMIT = 5 * 1024 ** 3

export type S3Options = {
  /** Used only by an encrypted backend's reads, see `createRelayRead`. */
  relay?: Platform['relay'] | null
  now?: () => number
  /** Tests make these small: the multipart part size, and the size above which a copy is made in parts. */
  partSize?: number
  copyLimit?: number
}

type Request = { query?: [string, string][], headers?: Record<string, string>, body?: Uint8Array<ArrayBuffer>, signal?: AbortSignal }

const encoder = new TextEncoder()

/** One S3 bucket under a prefix, every request made by this browser and signed here. */
export const createS3Store = (config: S3Config & { encrypted: boolean }, options: S3Options = {}): RawStore => {
  const now = options.now ?? Date.now
  const partSize = options.partSize ?? PART_SIZE
  const copyLimit = options.copyLimit ?? COPY_LIMIT
  const relayRead = createRelayRead(config, options.relay ?? null, now)
  const root = config.prefix ? `${config.prefix}/` : ''
  const keyOf = (path: string) => `${root}${path}`

  const signed = async (method: string, key: string, request: Request = {}) => {
    const payload = request.body ? await sha256Hex(request.body) : EMPTY_SHA256
    return signRequest(config, { method, key, query: request.query, headers: request.headers, payload, now: now() })
  }

  const call = async (method: string, key: string, request: Request = {}) => {
    const { url, headers } = await signed(method, key, request)
    return send(url, { method, headers, body: request.body, signal: request.signal })
  }

  // S3 can answer 200 with an error in the body for a copy or a completed upload.
  const text = async (response: Response, action: string) => {
    if (!response.ok) throw failure(response, action)
    const body = await response.text()
    if (/<Error[\s>]/.test(body)) throw rawError('unavailable', `${action}: ${xmlText(body, 'Message') ?? 'failed'}`)
    return body
  }

  const written = async (response: Response, action: string) => {
    if (response.status === 412 || response.status === 409) {
      drain(response)
      throw rawError('exists', `${action}: the object already exists`)
    }
    await text(response, action)
  }

  const size = async (path: string) => {
    const response = await call('HEAD', keyOf(path), { signal: brief() })
    drain(response)
    if (response.status === 404) return null
    if (!response.ok) throw failure(response, 'HEAD')
    return Number(response.headers.get('content-length'))
  }

  // Credentials without ListBucket get 403 for a missing key, so a denied look reads as free and If-None-Match decides.
  const taken = async (path: string) =>
    (await size(path).catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'denied') return null
      throw error
    })) !== null

  const startUpload = async (key: string, signal?: AbortSignal) => {
    const uploadId = xmlText(await text(await call('POST', key, { query: [['uploads', '']], signal }), 'CreateMultipartUpload'), 'UploadId')
    if (!uploadId) throw rawError('unavailable', 'CreateMultipartUpload answered no UploadId')
    const part = (number: number): [string, string][] => [['partNumber', String(number)], ['uploadId', uploadId]]
    const complete = async (etags: string[], condition: Record<string, string>, signal?: AbortSignal) => {
      const parts = etags.map((etag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${escapeXml(etag)}</ETag></Part>`)
      const body = encoder.encode(`<CompleteMultipartUpload>${parts.join('')}</CompleteMultipartUpload>`)
      await written(await call('POST', key, { query: [['uploadId', uploadId]], headers: condition, body, signal }), 'CompleteMultipartUpload')
    }
    const abort = () => {
      void call('DELETE', key, { query: [['uploadId', uploadId]] }).then(drain, () => {})
    }
    return { part, complete, abort }
  }

  const multipart = async (key: string, data: Data, condition: Record<string, string>, signal?: AbortSignal, onProgress?: (loaded: number) => void) => {
    const upload = await startUpload(key, signal)
    const parts = partsOf(data, partSize)
    const stop = new AbortController()
    const onAbort = () => stop.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort, { once: true })
    const etags: string[] = []
    const errors: unknown[] = []
    let loaded = 0
    let numbered = 0
    let chain: Promise<unknown> = Promise.resolve()
    const take = async () => {
      const bytes = await parts.next()
      return bytes && { number: ++numbered, bytes }
    }
    const next = () => {
      const result = chain.then(take)
      chain = result.catch(() => {})
      return result
    }
    const sendPart = async (number: number, body: Uint8Array<ArrayBuffer>) => {
      for (let attempt = 1; ; attempt++) {
        try {
          const response = await call('PUT', key, { query: upload.part(number), body, signal: stop.signal })
          if (!response.ok) throw failure(response, `UploadPart ${number}`)
          drain(response)
          const etag = response.headers.get('etag')
          if (!etag) throw rawError('unavailable', 'UploadPart answered no ETag: the bucket has to expose ETag to this site')
          return etag
        } catch (error) {
          if (attempt >= ATTEMPTS || stop.signal.aborted) throw error
        }
      }
    }
    const worker = async () => {
      for (let part = await next(); part && !stop.signal.aborted; part = await next()) {
        etags[part.number - 1] = await sendPart(part.number, part.bytes)
        loaded += part.bytes.byteLength
        onProgress?.(loaded)
      }
    }
    try {
      await Promise.all(Array.from({ length: IN_FLIGHT }, () => worker().catch((error: unknown) => {
        errors.push(error)
        stop.abort(error)
      })))
      if (signal?.aborted) throw signal.reason
      if (errors.length > 0) throw errors[0]
      await upload.complete(etags, condition, signal)
    } catch (error) {
      parts.cancel(error)
      upload.abort()
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  const store: Omit<RawStore, 'move' | 'test'> = {
    put: async (path, data, putOptions = {}) => {
      const { createOnly, signal, onProgress } = putOptions
      if (createOnly && (await taken(path))) throw rawError('exists', `${path} already exists`)
      const condition: Record<string, string> = createOnly ? { 'if-none-match': '*' } : {}
      if (data.size > partSize) return multipart(keyOf(path), data, condition, signal, onProgress)
      const body = await collect(data, partSize, signal)
      await written(await call('PUT', keyOf(path), { headers: condition, body, signal }), 'PUT')
      onProgress?.(data.size)
    },
    read: (path, start, end, signal) => {
      if (end <= start) return emptyStream()
      const key = keyOf(path)
      const range = `bytes=${start}-${end - 1}`
      return lazyStream(async () => {
        const response = await relayRead(
          async () => {
            const { url, headers } = await signed('GET', key, { headers: { range } })
            return send(url, { headers, signal })
          },
          (signedAt, expires) => presignGet(config, { key, now: signedAt, expires }),
          range,
          signal,
        )
        if (!response.ok) throw failure(response, 'GET')
        return rangeOf(response, start, end)
      })
    },
    size,
    remove: async path => {
      const response = await call('DELETE', keyOf(path), { signal: brief() })
      drain(response)
      if (!response.ok && response.status !== 404) throw failure(response, 'DELETE')
    },
    copy: async (from, to, copyOptions = {}) => {
      if (copyOptions.createOnly && (await taken(to))) throw rawError('exists', `${to} already exists`)
      const length = await size(from)
      if (length === null) throw rawError('not-found', `${from} is gone`)
      const condition: Record<string, string> = copyOptions.createOnly ? { 'if-none-match': '*' } : {}
      const source = { 'x-amz-copy-source': `/${encodeKey(`${config.bucket}/${keyOf(from)}`)}` }
      if (length <= copyLimit) return written(await call('PUT', keyOf(to), { headers: { ...source, ...condition } }), 'CopyObject')
      const upload = await startUpload(keyOf(to))
      try {
        const etags: string[] = []
        for (let start = 0; start < length; start += copyLimit) {
          const range = { 'x-amz-copy-source-range': `bytes=${start}-${Math.min(length, start + copyLimit) - 1}` }
          const body = await text(await call('PUT', keyOf(to), { query: upload.part(etags.length + 1), headers: { ...source, ...range } }), 'UploadPartCopy')
          etags.push(xmlText(body, 'ETag') ?? '')
        }
        await upload.complete(etags, condition)
      } catch (error) {
        upload.abort()
        throw error
      }
    },
    list: async prefix => {
      const under = `${root}${prefix ? `${prefix}/` : ''}`
      const entries: RawEntry[] = []
      let token: string | null = null
      do {
        const query: [string, string][] = [['list-type', '2'], ['prefix', under], ...(token ? [['continuation-token', token] as [string, string]] : [])]
        const body = await text(await call('GET', '', { query }), 'ListObjectsV2')
        for (const item of xmlAll(body, 'Contents')) {
          const key = xmlText(item, 'Key') ?? ''
          if (!key.startsWith(under) || key.endsWith('/')) continue
          entries.push({ path: key.slice(root.length), size: Number(xmlText(item, 'Size')), modified: Date.parse(xmlText(item, 'LastModified') ?? '') || 0 })
        }
        token = xmlText(body, 'IsTruncated') === 'true' ? xmlText(body, 'NextContinuationToken') : null
      } while (token)
      return entries
    },
  }
  return { ...store, move: moveByCopy(store), test: () => probe(store) }
}
