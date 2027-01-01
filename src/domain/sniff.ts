/** The only content types ever shown inline. Decided from a file's first bytes, never from its name or declared type. */
export const INLINE_TYPES = [
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac',
] as const

export type InlineType = typeof INLINE_TYPES[number]

export const isInlineType = (value: unknown): value is InlineType =>
  (INLINE_TYPES as readonly unknown[]).includes(value)

/** Video container types streamed over `/__media/` for the native `<video>` fallback when the hosted player cannot open. */
export const VIDEO_TYPES = [
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska',
  'video/x-msvideo', 'video/mp2t', 'video/mpeg', 'video/x-flv',
] as const

export type VideoType = typeof VIDEO_TYPES[number]

export type MediaType = InlineType | VideoType

export const isMediaType = (value: unknown): value is MediaType =>
  isInlineType(value) || (VIDEO_TYPES as readonly unknown[]).includes(value)

/** How many first bytes `kindOf` wants: enough for every signature, and the sample a text check reads. */
export const SNIFF_BYTES = 4_096

export const MAX_TEXT_BYTES = 2 * 1_048_576

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'yml', 'yaml', 'toml', 'xml',
  'svg', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'rs', 'go', 'sh', 'log', 'ini', 'conf', 'env',
])

/** Office document endings handled by the read-only viewer alongside PDF. */
export const OFFICE_EXTENSIONS = ['xlsx', 'xlsm', 'xls', 'docx', 'docm', 'dotx', 'pptx', 'pptm', 'ppsx', 'potx'] as const

/** Markdown endings rendered with the read-only text viewer. */
export const MARKDOWN_EXTENSIONS = ['md', 'markdown'] as const

const OFFICE_SET = new Set<string>(OFFICE_EXTENSIONS)
const MARKDOWN_SET = new Set<string>(MARKDOWN_EXTENSIONS)

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'])
const AVIF_BRANDS = new Set(['avif', 'avis'])
const IMAGE_BRANDS = new Set([...HEIF_BRANDS, ...AVIF_BRANDS])
const AUDIO_BRANDS = new Set(['M4A ', 'M4B '])

const has = (head: Uint8Array, text: string, offset = 0) =>
  head.length >= offset + text.length && Array.from(text).every((char, index) => head[offset + index] === char.charCodeAt(0))

const at = (head: Uint8Array, bytes: readonly number[], offset = 0) =>
  head.length >= offset + bytes.length && bytes.every((byte, index) => head[offset + index] === byte)

const brand = (head: Uint8Array): string | null =>
  has(head, 'ftyp', 4) && head.length >= 12 ? String.fromCharCode(...head.subarray(8, 12)) : null

const brands = (head: Uint8Array): string[] => {
  const major = brand(head)
  if (major === null) return []
  const end = Math.min(head.length, new DataView(head.buffer, head.byteOffset).getUint32(0))
  const found = [major]
  for (let offset = 16; offset + 4 <= end; offset += 4) found.push(String.fromCharCode(...head.subarray(offset, offset + 4)))
  return found
}

const riff = (head: Uint8Array, form: string) => has(head, 'RIFF') && has(head, form, 8)

const isMpegFrame = (head: Uint8Array) => {
  const [first = 0, second = 0, third = 0] = head
  if (head.length < 3 || first !== 0xff || (second & 0xe0) !== 0xe0) return false
  const version = (second >> 3) & 3
  const layer = (second >> 1) & 3
  return version !== 1 && layer !== 0 && third >> 4 !== 15 && ((third >> 2) & 3) !== 3
}

/** The inline type of a content from its first bytes alone (64 are enough). Never answers SVG, HTML or XML. */
export const sniffInline = (head: Uint8Array): InlineType | null => {
  if (at(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (at(head, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (has(head, 'GIF87a') || has(head, 'GIF89a')) return 'image/gif'
  if (riff(head, 'WEBP')) return 'image/webp'
  if (riff(head, 'WAVE')) return 'audio/wav'
  const major = brand(head)
  if (major === 'avif' || major === 'avis') return 'image/avif'
  if (major !== null && AUDIO_BRANDS.has(major)) return 'audio/mp4'
  if (has(head, 'fLaC')) return 'audio/flac'
  if (has(head, 'OggS')) return 'audio/ogg'
  if (has(head, 'ID3') || isMpegFrame(head)) return 'audio/mpeg'
  return null
}

const isProgramStream = (head: Uint8Array) => {
  if (!at(head, [0, 0, 1, 0xba])) return false
  // The pack header starts with 0010xxx1 for MPEG-1 or 01xxx1xx for MPEG-2.
  const flags = head[4] ?? 0
  return (flags & 0xf1) === 0x21 || (flags & 0xc4) === 0x44
}

const hasAscii = (head: Uint8Array, text: string, limit = head.length): boolean => {
  const end = Math.min(head.length, limit)
  for (let offset = 0; offset + text.length <= end; offset++) {
    if (has(head, text, offset)) return true
  }
  return false
}

/** The video container MIME type from a file's first bytes, or `null` when not a recognized video container. Give it 389 bytes when available. */
export const sniffVideoMime = (head: Uint8Array): VideoType | null => {
  const major = brand(head)
  if (major !== null) {
    if (IMAGE_BRANDS.has(major) || AUDIO_BRANDS.has(major)) return null
    return major === 'qt  ' ? 'video/quicktime' : 'video/mp4'
  }
  if (at(head, [0x1a, 0x45, 0xdf, 0xa3])) return hasAscii(head, 'webm', 64) ? 'video/webm' : 'video/x-matroska'
  if (riff(head, 'AVI ')) return 'video/x-msvideo'
  if (isProgramStream(head)) return 'video/mpeg'
  // M2TS puts a four-byte timestamp before each 188-byte packet. Check three sync bytes inside the file.
  if ((head[0] === 0x47 && head[188] === 0x47) || (head[4] === 0x47 && head[196] === 0x47 && head[388] === 0x47)) return 'video/mp2t'
  if (at(head, [0x46, 0x4c, 0x56, 0x01])) return 'video/x-flv'
  return null
}

/** A video container, played by a player that reads the bytes itself. Give it 389 bytes when the content has them. */
export const isVideoContainer = (head: Uint8Array): boolean => sniffVideoMime(head) !== null

/** A HEIF still image (HEIC and its kin) by the major brand of its `ftyp`: a video that only lists one as compatible stays a video. An AVIF is never one. */
export const isHeif = (head: Uint8Array): boolean => {
  const all = brands(head)
  return HEIF_BRANDS.has(all[0] ?? '') && !all.some(each => AVIF_BRANDS.has(each))
}

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** A PDF document identified strictly by `%PDF-` at offset 0. */
export const isPdf = (head: Uint8Array): boolean => has(head, '%PDF-')

/** An Office file identified by a ZIP or OLE2 header together with a supported Office ending. */
export const isOffice = (name: string, head: Uint8Array): boolean =>
  OFFICE_SET.has(extensionOf(name)) && (
    at(head, [0x50, 0x4b, 0x03, 0x04])
    || at(head, [0x50, 0x4b, 0x05, 0x06])
    || at(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  )

/** A text file by its extension, whose sample has no NUL and is UTF-8, a character cut at its end allowed. */
export const isText = (name: string, head: Uint8Array): boolean => {
  if (!TEXT_EXTENSIONS.has(extensionOf(name))) return false
  const sample = head.subarray(0, SNIFF_BYTES)
  if (sample.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true })
    return true
  } catch {
    return false
  }
}

export type Kind = 'image' | 'audio' | 'heif' | 'video' | 'pdf' | 'office' | 'markdown' | 'text' | 'none'

/** How a content may be shown, from its name, size and first bytes. Its declared type is never an input. */
export const kindOf = (
  name: string,
  size: number,
  head: Uint8Array,
): { kind: 'image' | 'audio', mime: InlineType } | { kind: 'heif' | 'video' | 'pdf' | 'office' | 'markdown' | 'text' | 'none' } => {
  const mime = sniffInline(head)
  if (mime) return { kind: mime.startsWith('image/') ? 'image' : 'audio', mime }
  if (isHeif(head)) return { kind: 'heif' }
  if (isVideoContainer(head)) return { kind: 'video' }
  if (isPdf(head)) return { kind: 'pdf' }
  if (isOffice(name, head)) return { kind: 'office' }
  if (size <= MAX_TEXT_BYTES && isText(name, head)) {
    return { kind: MARKDOWN_SET.has(extensionOf(name)) ? 'markdown' : 'text' }
  }
  return { kind: 'none' }
}
