import type { S3Config } from '../../domain/types'

import { copy } from '../../crypto/bytes'

/** What signing needs of an S3 backend. */
export type S3Target = Pick<S3Config, 'endpoint' | 'region' | 'bucket' | 'accessKeyId' | 'secretAccessKey' | 'pathStyle'>

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD'

const encoder = new TextEncoder()

const hex = (bytes: ArrayBuffer): string => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')

export const sha256Hex = async (data: Uint8Array | string): Promise<string> =>
  hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : copy(data)))

const hmac = async (key: Uint8Array<ArrayBuffer>, message: string): Promise<Uint8Array<ArrayBuffer>> => {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(message)))
}

const UNRESERVED = /[A-Za-z0-9\-_.~]/

/** RFC 3986 encoding as SigV4 wants it: every byte but the unreserved ones, `/` kept only in an object key. */
const encode = (value: string, keepSlash = false): string =>
  Array.from(encoder.encode(value), byte => {
    const char = String.fromCharCode(byte)
    return UNRESERVED.test(char) || (keepSlash && char === '/') ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }).join('')

export const encodeKey = (key: string): string => encode(key, true)

const target = (config: S3Target, key: string, query: [string, string][]) => {
  const base = new URL(config.endpoint)
  const host = config.pathStyle ? base.host : `${config.bucket}.${base.host}`
  const path = config.pathStyle ? `/${encode(config.bucket)}${key ? `/${encodeKey(key)}` : ''}` : `/${encodeKey(key)}`
  const canonicalQuery = query
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`)
    .join('&')
  return { host, path, canonicalQuery, url: `${base.protocol}//${host}${path}${canonicalQuery ? `?${canonicalQuery}` : ''}` }
}

const stamps = (now: number) => {
  const amzDate = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate, dateStamp: amzDate.slice(0, 8) }
}

const signature = async (config: S3Target, dateStamp: string, stringToSign: string): Promise<string> => {
  let key = await hmac(copy(encoder.encode(`AWS4${config.secretAccessKey}`)), dateStamp)
  for (const part of [config.region, 's3', 'aws4_request']) key = await hmac(key, part)
  return hex((await hmac(key, stringToSign)).buffer)
}

const sign = async (config: S3Target, request: {
  method: string
  path: string
  canonicalQuery: string
  headers: [string, string][]
  payload: string
  amzDate: string
  dateStamp: string
}) => {
  const sorted = [...request.headers].sort(([a], [b]) => (a < b ? -1 : 1))
  const signedHeaders = sorted.map(([name]) => name).join(';')
  const canonical = [
    request.method,
    request.path,
    request.canonicalQuery,
    sorted.map(([name, value]) => `${name}:${value}\n`).join(''),
    signedHeaders,
    request.payload,
  ].join('\n')
  const scope = `${request.dateStamp}/${config.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', request.amzDate, scope, await sha256Hex(canonical)].join('\n')
  return { scope, signedHeaders, signature: await signature(config, request.dateStamp, stringToSign) }
}

/**
 * Signs a request in its `Authorization` header (SigV4). `payload` is the body's SHA-256 in hex, `EMPTY_SHA256` for
 * none. Header names are lower case and all of them are signed. Answers the url and every header to send.
 */
export const signRequest = async (config: S3Target, request: {
  method: string
  key: string
  query?: [string, string][]
  headers?: Record<string, string>
  payload: string
  now: number
}): Promise<{ url: string, headers: Record<string, string> }> => {
  const { host, path, canonicalQuery, url } = target(config, request.key, request.query ?? [])
  const { amzDate, dateStamp } = stamps(request.now)
  const extra = Object.entries(request.headers ?? {}).map(([name, value]): [string, string] =>
    [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')])
  const headers: [string, string][] = [['host', host], ['x-amz-content-sha256', request.payload], ['x-amz-date', amzDate], ...extra]
  const signed = await sign(config, { method: request.method, path, canonicalQuery, headers, payload: request.payload, amzDate, dateStamp })
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${signed.scope}, SignedHeaders=${signed.signedHeaders}, Signature=${signed.signature}`
  return { url, headers: { ...Object.fromEntries(headers.slice(1)), authorization } }
}

/** A GET url signed in its query (SigV4), valid `expires` seconds from `now`. It carries a signature, never the secret key. */
export const presignGet = async (config: S3Target, request: { key: string, now: number, expires: number }): Promise<string> => {
  const { amzDate, dateStamp } = stamps(request.now)
  const query: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${dateStamp}/${config.region}/s3/aws4_request`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(request.expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
  const { host, path, canonicalQuery, url } = target(config, request.key, query)
  const signed = await sign(config, {
    method: 'GET', path, canonicalQuery, headers: [['host', host]], payload: UNSIGNED_PAYLOAD, amzDate, dateStamp,
  })
  return `${url}&X-Amz-Signature=${signed.signature}`
}
