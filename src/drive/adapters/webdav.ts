import type { HttpTransport } from '../http-transport'
import type { PutObjectInput, WebDavBackendConfig } from '../types'
import {
  createObjectExistsError,
  createRangedHttpReadable,
  formatCorsHint,
  joinLocator,
  MAX_BUFFERED_ADAPTER_BYTES,
  readInputToBytes,
  type RawStorageAdapter,
} from './types'

const toBase64Utf8 = (text: string): string => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary)
}

const buildAuthHeader = (config: WebDavBackendConfig): string | null => {
  if (config.authType === 'basic') {
    return `Basic ${toBase64Utf8(`${config.username ?? ''}:${config.password ?? ''}`)}`
  }
  if (config.authType === 'bearer' && config.token) {
    return `Bearer ${config.token}`
  }
  return null
}

const encodeDavPath = (baseUrl: string, fullLocator: string): string => {
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const segments = fullLocator
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
  return segments.length > 0 ? `${cleanBase}/${segments.join('/')}` : `${cleanBase}/`
}

export const createWebDavAdapter = (
  config: WebDavBackendConfig,
  transport: HttpTransport,
): RawStorageAdapter => {
  const auth = buildAuthHeader(config)
  const allowRelay = config.encrypted && config.authType === 'none'
  const createdDirs = new Set<string>()

  const makeHeaders = (extra?: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = { ...extra }
    if (auth) out.Authorization = auth
    return out
  }

  const ensureParentDirs = async (fullLocator: string): Promise<void> => {
    const parts = fullLocator.split('/').filter(Boolean)
    if (parts.length <= 1) return
    let current = ''
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]
      if (!seg) continue
      current = current ? `${current}/${seg}` : seg
      if (createdDirs.has(current)) continue
      const url = `${encodeDavPath(config.baseUrl, current)}/`
      const { response } = await transport.request(url, {
        method: 'MKCOL',
        headers: makeHeaders(),
        allowRelay: false,
      })
      void response.body?.cancel().catch(() => {})
      if (response.ok || response.status === 201 || response.status === 405) {
        createdDirs.add(current)
        continue
      }
      if (response.status === 401 || response.status === 403) {
        throw new Error(`WebDAV MKCOL denied (${response.status})`)
      }
      throw new Error(`WebDAV MKCOL failed for ${current} (${response.status})`)
    }
  }

  const checkExists = async (fullLocator: string): Promise<boolean> => {
    const { response } = await transport.request(encodeDavPath(config.baseUrl, fullLocator), {
      method: 'GET',
      headers: makeHeaders({ Range: 'bytes=0-0' }),
      fresh: true,
      allowRelay,
    })
    void response.body?.cancel().catch(() => {})
    if (response.status === 200 || response.status === 206 || response.status === 416) return true
    if (response.status === 404) return false
    throw new Error(`WebDAV check failed (${response.status})`)
  }

  const putBytes = async (
    fullLocator: string,
    rawLocator: string,
    bytes: Uint8Array<ArrayBuffer>,
    contentType: string,
    signal?: AbortSignal,
    createOnly?: boolean,
  ): Promise<void> => {
    if (createOnly && (await checkExists(fullLocator))) {
      throw createObjectExistsError(rawLocator)
    }
    const headers = makeHeaders({
      'content-type': contentType,
      ...(createOnly ? { 'If-None-Match': '*' } : {}),
    })
    const sendPut = async (): Promise<Response> => {
      await ensureParentDirs(fullLocator)
      const { response } = await transport.request(encodeDavPath(config.baseUrl, fullLocator), {
        method: 'PUT',
        headers,
        body: bytes,
        signal,
        allowRelay: false,
      })
      return response
    }
    let response = await sendPut()
    if (response.status === 409) {
      void response.body?.cancel().catch(() => {})
      createdDirs.clear()
      response = await sendPut()
    }
    void response.body?.cancel().catch(() => {})
    if (createOnly && response.status === 412) {
      throw createObjectExistsError(rawLocator)
    }
    if (!response.ok) {
      throw new Error(`WebDAV upload failed (${response.status})`)
    }
  }

  const readViaGet = async (
    fullLocator: string,
    signal?: AbortSignal,
    expectedSize?: number,
  ) =>
    createRangedHttpReadable({
      expectedSize,
      signal,
      fetchRange: async (rangeHeader, sig) => {
        const extra: Record<string, string> = {}
        if (rangeHeader) extra.Range = rangeHeader
        const { response } = await transport.request(encodeDavPath(config.baseUrl, fullLocator), {
          method: 'GET',
          headers: makeHeaders(extra),
          signal: sig,
          fresh: true,
          allowRelay,
        })
        return response
      },
    })

  return {
    kind: 'webdav',

    putRaw: async (locator, data: PutObjectInput, opts) => {
      const fullLocator = joinLocator(config.prefix, locator)
      const bytes = await readInputToBytes(data, opts?.signal, opts?.onProgress)
      await putBytes(
        fullLocator,
        locator,
        bytes,
        opts?.contentType || 'application/octet-stream',
        opts?.signal,
        opts?.createOnly,
      )
      return { size: bytes.byteLength }
    },

    getRaw: async (locator, opts) => {
      const fullLocator = joinLocator(config.prefix, locator)
      return readViaGet(fullLocator, opts?.signal, opts?.expectedSize)
    },

    deleteRaw: async (locator) => {
      const fullLocator = joinLocator(config.prefix, locator)
      const { response } = await transport.request(encodeDavPath(config.baseUrl, fullLocator), {
        method: 'DELETE',
        headers: makeHeaders(),
        allowRelay: false,
      })
      void response.body?.cancel().catch(() => {})
      if (!response.ok && response.status !== 404) {
        throw new Error(`WebDAV delete failed (${response.status})`)
      }
    },

    exists: async (locator) => checkExists(joinLocator(config.prefix, locator)),

    copyRaw: async (fromLocator, toLocator, opts) => {
      if (fromLocator === toLocator) {
        if (opts?.createOnly) throw createObjectExistsError(toLocator)
        return
      }
      const fullFrom = joinLocator(config.prefix, fromLocator)
      const fullTo = joinLocator(config.prefix, toLocator)
      if (opts?.createOnly && (await checkExists(fullTo))) {
        throw createObjectExistsError(toLocator)
      }
      await ensureParentDirs(fullTo)
      const destUrl = encodeDavPath(config.baseUrl, fullTo)
      const { response } = await transport.request(encodeDavPath(config.baseUrl, fullFrom), {
        method: 'COPY',
        headers: makeHeaders({ Destination: destUrl, Overwrite: opts?.createOnly ? 'F' : 'T' }),
        allowRelay: false,
      })
      void response.body?.cancel().catch(() => {})
      if (opts?.createOnly && response.status === 412) {
        throw createObjectExistsError(toLocator)
      }
      if (response.ok || response.status === 201 || response.status === 204) return

      if (response.status === 405 || response.status === 501) {
        const readable = await readViaGet(fullFrom)
        if (readable.size > MAX_BUFFERED_ADAPTER_BYTES) {
          throw new Error('Object exceeds 256 MiB browser copy limit on WebDAV hosts without COPY support')
        }
        const buf = new Uint8Array(await readable.arrayBuffer())
        await putBytes(fullTo, toLocator, buf, 'application/octet-stream', undefined, opts?.createOnly)
        return
      }

      throw new Error(`WebDAV copy failed (${response.status})`)
    },

    testConnection: async () => {
      try {
        const rootUrl = config.prefix
          ? `${encodeDavPath(config.baseUrl, config.prefix)}/`
          : `${config.baseUrl}/`
        let readVia: 'direct' | 'relay' = 'direct'
        try {
          const prop = await transport.request(rootUrl, {
            method: 'PROPFIND',
            headers: makeHeaders({ Depth: '0' }),
            allowRelay: false,
          })
          void prop.response.body?.cancel().catch(() => {})
          readVia = prop.via
          if (!prop.response.ok && prop.response.status !== 207) {
            if (prop.response.status === 405) {
              const fallback = await transport.request(rootUrl, {
                method: 'GET',
                headers: makeHeaders(),
                fresh: true,
                allowRelay,
              })
              void fallback.response.body?.cancel().catch(() => {})
              readVia = fallback.via
              if (!fallback.response.ok && fallback.response.status !== 404) {
                return { ok: false, canWrite: false, via: fallback.via, message: `WebDAV read failed (${fallback.response.status})` }
              }
            } else {
              return { ok: false, canWrite: false, via: prop.via, message: `WebDAV PROPFIND failed (${prop.response.status})` }
            }
          }
        } catch (propErr) {
          const fallback = await transport.request(rootUrl, {
            method: 'GET',
            headers: makeHeaders(),
            fresh: true,
            allowRelay,
          })
          void fallback.response.body?.cancel().catch(() => {})
          readVia = fallback.via
          if (!fallback.response.ok && fallback.response.status !== 404) {
            return { ok: false, canWrite: false, via: fallback.via, message: propErr instanceof Error ? propErr.message : 'WebDAV unreachable' }
          }
        }

        const probeRel = `.fkn-drive/.probe-${crypto.randomUUID()}`
        const probeLocator = joinLocator(config.prefix, probeRel)
        try {
          await putBytes(probeLocator, probeRel, new Uint8Array(new ArrayBuffer(1)), 'application/octet-stream')
          const del = await transport.request(encodeDavPath(config.baseUrl, probeLocator), {
            method: 'DELETE',
            headers: makeHeaders(),
            allowRelay: false,
          })
          void del.response.body?.cancel().catch(() => {})
          return {
            ok: true,
            canWrite: true,
            via: 'direct',
            message: 'Connected (read & write verified)',
          }
        } catch (writeErr) {
          return {
            ok: true,
            canWrite: false,
            via: readVia,
            message: writeErr instanceof Error ? writeErr.message : 'Write probe failed',
            corsHint: formatCorsHint(writeErr, 'webdav'),
          }
        }
      } catch (error) {
        return {
          ok: false,
          canWrite: false,
          message: error instanceof Error ? error.message : 'Unable to reach WebDAV endpoint',
          corsHint: formatCorsHint(error, 'webdav'),
        }
      }
    },
  }
}
