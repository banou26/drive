const MAX_NAME = 255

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
