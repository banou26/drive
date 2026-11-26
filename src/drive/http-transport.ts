export type TransportVia = 'direct' | 'relay'

export type TransportRequestInit = RequestInit & {
  /** Vary relay cache key with a nonce header when a fresh upstream answer is needed. */
  fresh?: boolean
  /** Allow fallback to FKN relay when direct fetch fails with CORS/network error (default true). */
  allowRelay?: boolean
}

export type HttpTransport = {
  request: (url: string, init?: TransportRequestInit) => Promise<{ response: Response, via: TransportVia }>
}

export class TransportCorsError extends Error {
  readonly code = 'cors-or-network'
  readonly method: string
  readonly url: string

  constructor(method: string, url: string, message?: string) {
    super(message ?? `Browser request blocked by CORS or network error (${method})`)
    this.name = 'TransportCorsError'
    this.method = method
    this.url = url
  }
}

const isPrivateIpv4 = (host: string): boolean => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

const isFknHost = (host: string): boolean => {
  const clean = host.toLowerCase().replace(/\.+$/, '')
  return clean === 'fkn.app' || clean.endsWith('.fkn.app') || clean === 'fkn.dev' || clean.endsWith('.fkn.dev')
}

/** Return true only for public internet HTTP/HTTPS targets that are not FKN platform domains. */
export const isPublicNonFknUrl = (rawUrl: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (typeof location !== 'undefined' && location.protocol === 'https:' && parsed.protocol === 'http:') {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (isPrivateIpv4(host)) return false
  if (host.includes(':')) {
    // Reject loopback, unspecified, ULA, IPv4-mapped, and link-local IPv6 addresses.
    if (
      host === '::'
      || host === '::1'
      || /^fe[89ab][0-9a-f]:/.test(host)
      || host.startsWith('fc')
      || host.startsWith('fd')
      || host.startsWith('::ffff:')
      || host.startsWith('0:0:0:0:0:ffff:')
    ) {
      return false
    }
  }
  if (isFknHost(host)) return false
  return true
}

export const isCorsOrNetworkError = (error: unknown): boolean =>
  error instanceof TypeError

/**
 * Direct-first HTTP transport: always issues direct browser fetch first, falling back to the FKN
 * relay only when CORS/network blocks direct access on relay-eligible public GET calls.
 */
export const createHttpTransport = (
  relayFetch?: (input: string, init?: RequestInit) => Promise<Response>,
): HttpTransport => ({
  request: async (url: string, init: TransportRequestInit = {}) => {
    const { fresh, allowRelay = true, ...fetchInit } = init
    const method = (fetchInit.method ?? 'GET').toUpperCase()

    try {
      const response = await globalThis.fetch(url, fetchInit)
      return { response, via: 'direct' }
    } catch (error) {
      if (fetchInit.signal?.aborted) throw error
      if (!isCorsOrNetworkError(error)) throw error

      const relayEligible = Boolean(relayFetch)
        && allowRelay
        && method === 'GET'
        && isPublicNonFknUrl(url)
        && !(fetchInit.body instanceof ReadableStream)

      if (!relayEligible || !relayFetch) {
        throw new TransportCorsError(
          method,
          url,
          method === 'GET'
            ? 'Direct GET request failed (check CORS or network connectivity)'
            : `CORS preflight or direct ${method} request was blocked by the storage host`,
        )
      }

      const headers = new Headers(fetchInit.headers)
      if (fresh) {
        headers.set('x-drive-nonce', crypto.randomUUID())
      }
      const response = await relayFetch(url, {
        ...fetchInit,
        headers,
      })
      return { response, via: 'relay' }
    }
  },
})
