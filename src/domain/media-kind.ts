export const IMAGE_EXTENSIONS = 'jpg jpeg png gif bmp webp avif heic heif jxl tif tiff svg dng raw arw cr2 cr3 nef orf raf rw2 psd pef srw ico'

export const VIDEO_EXTENSIONS = 'mp4 mov mkv m4v webm avi mpg mpeg m2ts mts wmv flv 3gp ogv'

const imageExtensions = new Set(IMAGE_EXTENSIONS.split(' '))
const videoExtensions = new Set(VIDEO_EXTENSIONS.split(' '))

/** Lowercase file extension without its leading dot, or empty when none exists. */
export const fileExtension = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Coarse image or video classification from MIME type first, then filename extension. */
export const mediaKindOf = (name: string, mime?: string): 'image' | 'video' | null => {
  const type = mime?.trim().toLowerCase() ?? ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  const ext = fileExtension(name)
  if (imageExtensions.has(ext)) return 'image'
  if (videoExtensions.has(ext)) return 'video'
  return null
}
