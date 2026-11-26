import type { S3BackendConfig } from '../types'

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

const toHex = (bytes: ArrayBuffer | Uint8Array): string => {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let hex = ''
  for (let i = 0; i < arr.byteLength; i++) {
    hex += (arr[i] ?? 0).toString(16).padStart(2, '0')
  }
  return hex
}

const sha256Hex = async (data: Uint8Array | string): Promise<string> => {
  const bytes = typeof data === 'string'
    ? new TextEncoder().encode(data)
    : data
  if (bytes.byteLength === 0) return EMPTY_SHA256
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return toHex(await crypto.subtle.digest('SHA-256', copy))
}

const hmacSha256 = async (key: Uint8Array<ArrayBuffer>, message: string): Promise<Uint8Array<ArrayBuffer>> => {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message))
  return new Uint8Array(sig)
}

const encodeRfc3986 = (value: string, keepSlash = false): string => {
  const bytes = new TextEncoder().encode(value)
  let out = ''
  for (const byte of bytes) {
    const ch = String.fromCharCode(byte)
    if (
      (byte >= 0x41 && byte <= 0x5a)
      || (byte >= 0x61 && byte <= 0x7a)
      || (byte >= 0x30 && byte <= 0x39)
      || ch === '-' || ch === '_' || ch === '.' || ch === '~'
      || (keepSlash && ch === '/')
    ) {
      out += ch
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    }
  }
  return out
}

export const encodeS3KeyPath = (key: string): string =>
  key
    .split('/')
    .filter((seg, idx) => seg.length > 0 || idx > 0)
    .map((seg) => encodeRfc3986(seg, false))
    .join('/')

const isIpv4OrLocal = (hostname: string): boolean =>
  hostname === 'localhost'
  || hostname.includes(':')
  || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)

/** Construct target S3 URL and canonical path using either path-style or virtual-hosted-style addressing. */
export const buildS3Target = (
  config: Pick<S3BackendConfig, 'endpoint' | 'bucket' | 'forcePathStyle'>,
  objectKey: string,
  queryEntries: Array<[string, string]> = [],
): { url: string, canonicalUri: string, hostHeader: string, canonicalQuery: string } => {
  const base = new URL(config.endpoint)
  const basePath = base.pathname.replace(/\/+$/, '')
  const usePathStyle = config.forcePathStyle
    || basePath.length > 0
    || isIpv4OrLocal(base.hostname)
    || config.bucket.includes('.')
    || config.bucket !== config.bucket.toLowerCase()
  const cleanKey = objectKey.replace(/^\/+/, '')
  const encodedKey = cleanKey ? encodeS3KeyPath(cleanKey) : ''
  const encodedBucket = encodeRfc3986(config.bucket, false)

  let hostHeader = base.host
  let canonicalUri: string
  if (usePathStyle) {
    canonicalUri = encodedKey ? `${basePath}/${encodedBucket}/${encodedKey}` : `${basePath}/${encodedBucket}`
  } else {
    hostHeader = `${config.bucket}.${base.host}`
    canonicalUri = encodedKey ? `/${encodedKey}` : '/'
  }
  if (!canonicalUri.startsWith('/')) canonicalUri = `/${canonicalUri}`

  const encodedQuery = queryEntries
    .map(([k, v]) => [encodeRfc3986(k, false), encodeRfc3986(v, false)] as [string, string])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
  const canonicalQuery = encodedQuery.map(([k, v]) => `${k}=${v}`).join('&')

  const url = `${base.protocol}//${hostHeader}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`
  return { url, canonicalUri, hostHeader, canonicalQuery }
}

const formatAmzDate = (date: Date): { amzDate: string, dateStamp: string } => {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

export type SignedS3Request = {
  url: string
  headers: Record<string, string>
}

/** Sign an S3 request with AWS Signature Version 4 (`AWS4-HMAC-SHA256`) using WebCrypto. */
export const signS3Request = async (options: {
  config: Pick<S3BackendConfig, 'endpoint' | 'bucket' | 'region' | 'accessKeyId' | 'secretAccessKey' | 'forcePathStyle'>
  method: string
  key: string
  query?: Array<[string, string]>
  body?: Uint8Array | string
  extraHeaders?: Record<string, string>
  now?: Date
}): Promise<SignedS3Request> => {
  const { config, method, key, query = [], body, extraHeaders = {}, now = new Date() } = options
  const target = buildS3Target(config, key, query)
  const { amzDate, dateStamp } = formatAmzDate(now)
  const payloadHash = body === undefined ? EMPTY_SHA256 : await sha256Hex(body)

  const signHeaders = new Map<string, string>()
  signHeaders.set('host', target.hostHeader)
  signHeaders.set('x-amz-content-sha256', payloadHash)
  signHeaders.set('x-amz-date', amzDate)
  for (const [k, v] of Object.entries(extraHeaders)) {
    const lower = k.toLowerCase()
    if (lower !== 'host') signHeaders.set(lower, v.trim().replace(/\s+/g, ' '))
  }

  const sortedNames = Array.from(signHeaders.keys()).sort()
  const canonicalHeaders = sortedNames.map((name) => `${name}:${signHeaders.get(name) ?? ''}\n`).join('')
  const signedHeaders = sortedNames.join(';')

  const canonicalRequest = [
    method.toUpperCase(),
    target.canonicalUri,
    target.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const scope = `${dateStamp}/${config.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    await sha256Hex(canonicalRequest),
  ].join('\n')

  const kSecret = new TextEncoder().encode(`AWS4${config.secretAccessKey}`)
  const kSecretCopy = new Uint8Array(new ArrayBuffer(kSecret.byteLength))
  kSecretCopy.set(kSecret)
  const kDate = await hmacSha256(kSecretCopy, dateStamp)
  const kRegion = await hmacSha256(kDate, config.region)
  const kService = await hmacSha256(kRegion, 's3')
  const kSigning = await hmacSha256(kService, 'aws4_request')
  const signature = toHex(await hmacSha256(kSigning, stringToSign))

  const outHeaders: Record<string, string> = {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    ...extraHeaders,
  }

  return { url: target.url, headers: outHeaders }
}
