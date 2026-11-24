export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024
export const MAX_IMAGE_PREVIEW_BYTES = 32 * 1024 * 1024
export const MAX_MEDIA_PREVIEW_BYTES = 64 * 1024 * 1024

export type PreviewKind = 'image' | 'video' | 'audio' | 'text' | 'none'

const SAFE_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/ogg'])
const SAFE_AUDIO_MIMES = new Set(['audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac'])

const TEXT_MIMES = new Set([
  'application/json',
  'application/xml',
  'image/svg+xml',
])

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'yml', 'yaml', 'toml', 'xml',
  'svg', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'py', 'rs', 'go', 'sh', 'log', 'ini', 'conf', 'env',
])

const startsWith = (bytes: Uint8Array, prefix: readonly number[], offset = 0): boolean => {
  if (bytes.length < offset + prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false
  }
  return true
}

/**
 * Magic-byte check strictly for raster image formats safe inside `<img>`.
 * SVG, HTML, XHTML, and XML always return null so active content is never minted as a same-origin blob URL.
 */
export const sniffRasterMime = (bytes: Uint8Array): string | null => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return 'image/gif'
  }
  // RIFF....WEBP
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46])
    && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) return 'image/webp'
  // ISO BMFF ftyp avif / avis
  if (
    startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)
    && (startsWith(bytes, [0x61, 0x76, 0x69, 0x66], 8) || startsWith(bytes, [0x61, 0x76, 0x69, 0x73], 8))
  ) return 'image/avif'
  return null
}

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

export const isLikelyTextBytes = (bytes: Uint8Array): boolean => {
  const sample = bytes.subarray(0, 4096)
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i] ?? 0
    if (b === 0) return false
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample)
    return true
  } catch {
    return false
  }
}

export const classifyPreview = (
  entry: { name: string, mime: string, size: number },
  headerBytes?: Uint8Array,
): PreviewKind => {
  const mime = entry.mime.split(';')[0]?.trim().toLowerCase() ?? ''
  const ext = extensionOf(entry.name)

  // Active document formats (HTML, SVG, XML) only ever preview as escaped plain text, never rendered markup.
  if (ext === 'svg' || ext === 'html' || ext === 'htm' || mime === 'image/svg+xml' || mime === 'text/html') {
    return entry.size <= MAX_TEXT_PREVIEW_BYTES ? 'text' : 'none'
  }

  if (headerBytes) {
    const raster = sniffRasterMime(headerBytes)
    if (raster) return entry.size <= MAX_IMAGE_PREVIEW_BYTES ? 'image' : 'none'
  } else if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
    return entry.size <= MAX_IMAGE_PREVIEW_BYTES ? 'image' : 'none'
  }

  if (SAFE_VIDEO_MIMES.has(mime) && entry.size <= MAX_MEDIA_PREVIEW_BYTES) return 'video'
  if (SAFE_AUDIO_MIMES.has(mime) && entry.size <= MAX_MEDIA_PREVIEW_BYTES) return 'audio'

  if (
    entry.size <= MAX_TEXT_PREVIEW_BYTES
    && (mime.startsWith('text/') || TEXT_MIMES.has(mime) || TEXT_EXTS.has(ext))
  ) {
    return 'text'
  }

  return 'none'
}

export const decodeTextPreview = (bytes: Uint8Array): { text: string, truncated: boolean } => {
  const truncated = bytes.byteLength > MAX_TEXT_PREVIEW_BYTES
  const slice = truncated ? bytes.subarray(0, MAX_TEXT_PREVIEW_BYTES) : bytes
  return {
    text: new TextDecoder('utf-8', { fatal: false }).decode(slice),
    truncated,
  }
}
