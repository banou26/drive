import { isHeif, SNIFF_BYTES } from '../domain/sniff'
import { decodeHeif } from './heif'

export type Thumb = { bytes: Uint8Array, width: number, height: number, tint: string }

const EDGE = 512
const QUALITY = 0.75
const PICTURE_EDGE = 8192
const PICTURE_QUALITY = 0.9

const hex = (value: number) => value.toString(16).padStart(2, '0')

const decode = async (file: Blob) =>
  isHeif(new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())) ? decodeHeif(file) : createImageBitmap(file, { imageOrientation: 'from-image' })

/** A small WebP of a picture, turned as the file says, its long edge at most 512, and its average colour. Worker only. */
export const makeThumb = async (file: Blob): Promise<Thumb | null> => {
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await decode(file)
    if (!bitmap) return null
    const scale = Math.min(1, EDGE / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(bitmap, 0, 0, width, height)
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: QUALITY })
    const dot = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
    if (!dot) return null
    dot.drawImage(canvas, 0, 0, 1, 1)
    const [r = 0, g = 0, b = 0] = dot.getImageData(0, 0, 1, 1).data
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, tint: `#${hex(r)}${hex(g)}${hex(b)}` }
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

/** A HEIF picture as a JPEG a page can show, its long edge at most 8192, or `null` when it cannot be decoded. Worker only. */
export const makePicture = async (file: Blob): Promise<Blob | null> => {
  const bitmap = await decodeHeif(file)
  if (!bitmap) return null
  try {
    const scale = Math.min(1, PICTURE_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: PICTURE_QUALITY })
  } finally {
    bitmap.close()
  }
}
