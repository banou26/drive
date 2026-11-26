// Chromium and Firefox fail saves around 244 to 250 UTF-8 bytes due to temporary filesystem prefixes.
const MAX_NAME_BYTES = 200
const MAX_EXTENSION = 10

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length

/** The name cut to at most 200 UTF-8 bytes, keeping an extension of up to 10 characters. */
export const fitName = (asked: string): string => {
  const name = asked.toWellFormed()
  if (utf8Bytes(name) <= MAX_NAME_BYTES) return name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION ? name.slice(dot) : ''
  let stem = ''
  for (const char of name.slice(0, name.length - extension.length)) {
    if (utf8Bytes(stem + char + extension) > MAX_NAME_BYTES) break
    stem += char
  }
  return stem + extension
}

/** An attachment header with a printable ASCII fallback and the exact name as RFC 5987 `filename*`. */
export const disposition = (asked: string): string => {
  const name = fitName(asked || 'download')
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`
}
