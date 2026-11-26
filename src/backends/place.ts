/** A name every store accepts: control characters become `_`, NUL goes, and an empty, `.` or `..` name is `unnamed`. */
export const sanitizeSegment = (segment: string): string => {
  const cleaned = Array.from(segment.replaceAll('\0', ''), char => {
    const code = char.charCodeAt(0)
    return code < 0x20 || code === 0x7f ? '_' : char
  }).join('').trim()
  return !cleaned || cleaned === '.' || cleaned === '..' ? 'unnamed' : cleaned
}

/** A tree path as a store path: `/` or `\` separated, every segment sanitized, never empty. */
export const placePath = (path: string): string => {
  const segments = path.split(/[\\/]+/).filter(Boolean).map(sanitizeSegment)
  return (segments.length > 0 ? segments : ['unnamed']).join('/')
}

/** `path` with ` (<tag>)` before the extension of its last segment. */
export const taggedPath = (path: string, tag: string): string => {
  const cut = path.lastIndexOf('/') + 1
  const name = path.slice(cut)
  const dot = name.lastIndexOf('.')
  const [stem, extension] = dot <= 0 || dot === name.length - 1 ? [name, ''] : [name.slice(0, dot), name.slice(dot)]
  return `${path.slice(0, cut)}${sanitizeSegment(`${stem} (${tag})${extension}`)}`
}
