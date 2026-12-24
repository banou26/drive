const CDN_BASE = 'https://cdn.fkn.app/'
const REPORT_EMAIL = 'admin@horionsoftware.com'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY = /^[A-Za-z0-9_-]{43}$/

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

const fromBase64Url = (text: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4))
    return Uint8Array.from(binary, char => char.charCodeAt(0))
  } catch {
    return null
  }
}

const objectId = (locator: string): string | null => {
  if (!locator.startsWith(CDN_BASE)) return null
  const id = locator.slice(CDN_BASE.length)
  return UUID.test(id) ? id.toLowerCase() : null
}

const isHidden = (code: number) =>
  code < 0x20
  || (code >= 0x7f && code <= 0x9f)
  || code === 0x00ad
  || code === 0x061c
  || code === 0x200e
  || code === 0x200f
  || code === 0x2028
  || code === 0x2029
  || (code >= 0x202a && code <= 0x202e)
  || (code >= 0x2066 && code <= 0x2069)
  || code === 0xfeff

const displayName = (bytes: Uint8Array): string | null => {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const shown = Array.from(text).filter(char => !isHidden(char.charCodeAt(0))).join('').trim()
    return shown || null
  } catch {
    return null
  }
}

export type ShareKind = 'file' | 'folder' | 'album'

const KINDS = new Map<string | undefined, ShareKind>([[undefined, 'file'], ['d', 'folder'], ['a', 'album']])

/**
 * `<origin>/s/<object uuid>#<key>.<name as base64url of UTF-8>`, followed by `.d` for a folder or `.a` for an album,
 * whose object is then a manifest. The key and name sit in the fragment, which no request carries.
 */
export const shareUrl = (origin: string, locator: string, key: string, name: string, kind: ShareKind): string => {
  const id = objectId(locator)
  if (!id) throw new Error('The stored copy has no shareable address.')
  if (!KEY.test(key)) throw new Error('The key cannot be shared.')
  const encoded = name ? toBase64Url(new TextEncoder().encode(name)) : ''
  const fragment = kind === 'file' ? (encoded ? `${key}.${encoded}` : key) : `${key}.${encoded}.${kind === 'folder' ? 'd' : 'a'}`
  return `${origin.replace(/\/$/, '')}/s/${id}#${fragment}`
}

export type ShareLink = { locator: string, key: string, name: string | null, kind: ShareKind }

/** The object, key, kind and display name a share link names, the name without control or direction characters. */
export const parseShare = (pathname: string, hash: string): ShareLink | null => {
  const id = /^\/s\/([0-9a-f-]+)\/?$/i.exec(pathname)?.[1]
  if (!id || !UUID.test(id)) return null
  const [key = '', name, mark, ...rest] = (hash.startsWith('#') ? hash.slice(1) : hash).split('.')
  const kind = KINDS.get(mark)
  if (!KEY.test(key) || !kind || rest.length > 0) return null
  const bytes = name ? fromBase64Url(name) : null
  return { locator: `${CDN_BASE}${id.toLowerCase()}`, key, name: bytes ? displayName(bytes) : null, kind }
}

/** A mail to report a stored object. It carries the object's address only, never its key. */
export const reportMailto = (locator: string): string => {
  const id = objectId(locator)
  const subject = encodeURIComponent(`Report stored file ${id ?? ''}`.trim())
  const body = encodeURIComponent(`Object URL: ${id ? `${CDN_BASE}${id}` : locator}\n\nReason:\n`)
  return `mailto:${REPORT_EMAIL}?subject=${subject}&body=${body}`
}
