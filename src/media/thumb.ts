export type Thumb = { bytes: Uint8Array, width: number, height: number, tint: string }

const EDGE = 512
const QUALITY = 0.75

const hex = (value: number) => value.toString(16).padStart(2, '0')

/** A small WebP of a picture, turned as the file says, its long edge at most 512, and its average colour. Worker only. */
export const makeThumb = async (file: Blob): Promise<Thumb | null> => {
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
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
