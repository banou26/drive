import { createSha256 } from '../crypto/sha256'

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

/** A path as storage that ignores case takes it, like OneDrive and the disks of macOS and Windows. */
export const folded = (path: string): string => path.normalize('NFC').toLowerCase()

/** The tag that belongs to `id`. It starts with a letter, since digits alone could be a date that a person has put in a name. */
export const tagOf = (id: string): string => {
  const hash = createSha256()
  hash.update(new TextEncoder().encode(id))
  return `f${hash.digest().slice(0, 7)}`
}

/** `path` without the tag that `taggedPath` put in it, 8 hex digits of which one at least is a letter. */
export const untagged = (path: string): string => path.replace(/ \((?=\d*[a-f])[0-9a-f]{8}\)(?=(\.[^./]+)?$)/, '')

/** `path` with ` (<tag>)` before the extension of its last segment. */
export const taggedPath = (path: string, tag: string): string => {
  const cut = path.lastIndexOf('/') + 1
  const name = path.slice(cut)
  const dot = name.lastIndexOf('.')
  const [stem, extension] = dot <= 0 || dot === name.length - 1 ? [name, ''] : [name.slice(0, dot), name.slice(dot)]
  return `${path.slice(0, cut)}${sanitizeSegment(`${stem} (${tag})${extension}`)}`
}
