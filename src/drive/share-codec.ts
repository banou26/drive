export const CDN_BASE = 'https://cdn.fkn.app'

export const REPORT_EMAIL = 'admin@fkn.app'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_RE = /^[A-Za-z0-9_-]{43}$/

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const fromBase64Url = (encoded: string): Uint8Array | null => {
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null
  const padLen = (4 - (encoded.length % 4)) % 4
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen)
  try {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

export const extractObjectId = (url: string): string | null => {
  if (!url.startsWith(`${CDN_BASE}/`)) return null
  const id = url.slice(CDN_BASE.length + 1)
  return UUID_RE.test(id) ? id : null
}

export const cdnUrlForId = (id: string): string | null =>
  UUID_RE.test(id) ? `${CDN_BASE}/${id.toLowerCase()}` : null

export const encodeShareHash = (key: string, name?: string): string => {
  if (!KEY_RE.test(key)) throw new Error('Invalid object key for share link')
  if (!name) return `#${key}`
  const encodedName = toBase64Url(new TextEncoder().encode(name))
  return `#${key}.${encodedName}`
}

const isUnsafeDisplayCode = (code: number): boolean =>
  code < 0x20
  || code === 0x7f
  || (code >= 0x80 && code <= 0x9f)
  || code === 0x00ad
  || code === 0x061c
  || code === 0x200e
  || code === 0x200f
  || code === 0x2028
  || code === 0x2029
  || (code >= 0x202a && code <= 0x202e)
  || (code >= 0x2066 && code <= 0x2069)
  || code === 0xfeff

const sanitizeDisplayName = (raw: string): string => {
  let cleaned = ''
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (!isUnsafeDisplayCode(code)) cleaned += raw[i]
  }
  return cleaned.trim()
}

export const decodeShareHash = (hash: string): { key: string, name: string | null } | null => {
  const clean = hash.startsWith('#') ? hash.slice(1) : hash
  if (!clean) return null
  const dot = clean.indexOf('.')
  const key = dot === -1 ? clean : clean.slice(0, dot)
  if (!KEY_RE.test(key)) return null
  if (dot === -1) return { key, name: null }
  const encodedName = clean.slice(dot + 1)
  if (!encodedName) return { key, name: null }
  const bytes = fromBase64Url(encodedName)
  if (!bytes) return { key, name: null }
  try {
    const decoded = sanitizeDisplayName(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return { key, name: decoded || null }
  } catch {
    return { key, name: null }
  }
}

export const buildShareUrl = (origin: string, objectUrl: string, key: string, name: string): string => {
  const id = extractObjectId(objectUrl)
  if (!id) throw new Error('Invalid stored object url')
  return `${origin.replace(/\/$/, '')}/s/${id}${encodeShareHash(key, name)}`
}

export const parseShareLink = (pathname: string, hash: string): {
  id: string
  objectUrl: string
  key: string
  name: string | null
} | null => {
  const match = /^\/s\/([0-9a-f-]+)\/?$/i.exec(pathname)
  if (!match) return null
  const id = match[1]
  if (!id) return null
  const objectUrl = cdnUrlForId(id)
  if (!objectUrl) return null
  const fragment = decodeShareHash(hash)
  if (!fragment) return null
  return { id: id.toLowerCase(), objectUrl, key: fragment.key, name: fragment.name }
}

/** Report mailto carries only the CDN object URL so the decryption key never leaves the browser. */
export const buildReportMailto = (objectUrl: string): string => {
  const id = extractObjectId(objectUrl)
  const target = id ? `${CDN_BASE}/${id.toLowerCase()}` : objectUrl
  const subject = encodeURIComponent(`Report stored file ${id ?? ''}`.trim())
  const body = encodeURIComponent(`Object URL: ${target}\n\nReason:\n`)
  return `mailto:${REPORT_EMAIL}?subject=${subject}&body=${body}`
}
