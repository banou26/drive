export const MAX_NAME = 255

const isControl = (char: string) => {
  const code = char.charCodeAt(0)
  return code < 0x20 || (code >= 0x7F && code <= 0x9F)
}

/** The trimmed name when it can name a node or an album: 1 to 255 characters, no `/` and no control character. Else `null`. */
export const validName = (name: string): string | null => {
  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_NAME || trimmed.includes('/')) return null
  return Array.from(trimmed).some(isControl) ? null : trimmed
}

/** What a copy beside `name` is called: `name (copy).ext`, or with a number when that is taken. */
export const copyName = (name: string, isTaken: (name: string) => boolean): string => {
  const dot = name.lastIndexOf('.')
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let count = 1; ; count++) {
    const copy = `${safeName(stem, 200)} (copy${count > 1 ? ` ${count}` : ''})${extension}`
    if (!isTaken(copy)) return copy
  }
}

/**
 * A name a link can carry for a file whose own name is not a valid one (a file keeps whatever name it was uploaded
 * with): control characters and `/` become `_`, it is cut to `max` characters, never inside of one that takes two, half
 * of one becomes the replacement character, and an empty result reads `file`.
 */
export const safeName = (name: string, max = MAX_NAME): string => {
  let cleaned = ''
  for (const char of name.toWellFormed().trim()) {
    if (cleaned.length + char.length > max) break
    cleaned += isControl(char) || char === '/' ? '_' : char
  }
  return cleaned.trim() || 'file'
}

/** A path as storage that ignores case takes it, like OneDrive and the disks of macOS and Windows. */
export const folded = (path: string): string => path.normalize('NFC').toLowerCase()
