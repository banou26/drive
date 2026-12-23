import type { Box, ReadAt } from './boxes'
import type { Exif } from './exif'

import { child, children, topBoxes, typeOf, u16, u32, u64 } from './boxes'
import { readTiff } from './exif'

export const MAX_META = 4 * 1_048_576
const MAX_EXIF = 1_048_576
const MAX_PIXELS = 100_000_000

const readMeta = async (read: ReadAt, size: number) => {
  for await (const { type, start, end } of topBoxes(read, size)) {
    if (type !== 'meta') continue
    if (end - start > MAX_META) break
    const bytes = await read(start, end - start)
    return { at: start, bytes, boxes: children(bytes, 4, bytes.length) }
  }
  return null
}

type Meta = NonNullable<Awaited<ReturnType<typeof readMeta>>>

const find = (meta: Meta, type: string) => meta.boxes.find(box => box.type === type)

const uint = (bytes: Uint8Array, at: number, size: number) =>
  size === 0 ? 0 : size === 4 ? u32(bytes, at) : size === 8 ? u64(bytes, at) : undefined

/** The items of a type. One is `packed` when it is compressed, which only a `mime` one can be. */
const itemsOfType = (meta: Meta, type: string): Array<{ id: number, packed: boolean }> => {
  const { bytes } = meta
  const iinf = find(meta, 'iinf')
  if (!iinf) return []
  const first = iinf.start + (bytes[iinf.start] === 0 ? 6 : 8)
  return children(bytes, first, iinf.end).flatMap(infe => {
    const version = bytes[infe.start] ?? 0
    if (infe.type !== 'infe' || version < 2) return []
    const wide = version >= 3
    const id = wide ? u32(bytes, infe.start + 4) : u16(bytes, infe.start + 4)
    const at = infe.start + (wide ? 10 : 8)
    if (id === undefined || typeOf(bytes, at) !== type) return []
    // Its name, what it is, and how it is packed.
    const [, , packed] = String.fromCharCode(...bytes.subarray(at + 4, Math.min(infe.end, at + 1_000))).split('\0')
    return [{ id, packed: type === 'mime' && !!packed }]
  })
}

/** Where an item lies in the file, as `[offset, length]` extents, `null` for one that is put together from others. */
const extentsOf = (meta: Meta, item: number): Array<[number, number]> | null => {
  const { bytes } = meta
  const iloc = find(meta, 'iloc')
  const version = iloc ? bytes[iloc.start] ?? 0 : 3
  if (!iloc || version > 2) return null
  const sizes = u16(bytes, iloc.start + 4) ?? 0
  const [offsetSize, lengthSize, baseSize, indexSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version > 0 ? sizes & 15 : 0]
  const count = version < 2 ? u16(bytes, iloc.start + 6) : u32(bytes, iloc.start + 6)
  let at = iloc.start + (version < 2 ? 8 : 10)
  for (let index = 0; index < (count ?? 0) && at < iloc.end; index++) {
    const id = version < 2 ? u16(bytes, at) : u32(bytes, at)
    at += version < 2 ? 2 : 4
    const method = version > 0 ? (u16(bytes, at) ?? 0) & 15 : 0
    at += version > 0 ? 4 : 2
    const base = uint(bytes, at, baseSize)
    at += baseSize
    const extents = u16(bytes, at) ?? 0
    at += 2
    const found: Array<[number, number]> = []
    for (let each = 0; each < extents; each++) {
      at += indexSize
      const offset = uint(bytes, at, offsetSize)
      const length = uint(bytes, at + offsetSize, lengthSize)
      at += offsetSize + lengthSize
      if (base === undefined || offset === undefined || length === undefined) return null
      found.push([base + offset, length])
    }
    if (id !== item) continue
    if (method === 0) return found
    const idat = find(meta, 'idat')
    return method === 1 && idat ? found.map(([offset, length]) => [meta.at + idat.start + offset, length]) : null
  }
  return null
}

const exifOf = async (read: ReadAt, size: number): Promise<Exif> => {
  const meta = await readMeta(read, size)
  const item = meta ? itemsOfType(meta, 'Exif')[0] : undefined
  const extents = meta && item ? extentsOf(meta, item.id) : null
  const total = extents?.reduce((sum, [, length]) => sum + length, 0) ?? 0
  if (!extents || total < 4 || total > MAX_EXIF || extents.some(([offset, length]) => offset + length > size)) return {}
  const data = new Uint8Array(total)
  let filled = 0
  for (const [offset, length] of extents) {
    data.set((await read(offset, length)).subarray(0, length), filled)
    filled += length
  }
  return readTiff(data.subarray(4 + (u32(data, 0) ?? total)))
}

/** What a HEIF file's `Exif` item says. Reads the top level box headers, `meta` and that item alone. Never throws. */
export const readHeifExif = (read: ReadAt, size: number): Promise<Exif> => exifOf(read, size).catch(() => ({}))

export type MetadataItem = { type: 'Exif' | 'mime', packed: boolean, extents: Array<[number, number]> | null }

/** A HEIF file's Exif and XMP items, each with where it lies in the file, see `extentsOf`. */
export const readMetadataItems = async (read: ReadAt, size: number): Promise<MetadataItem[]> => {
  const meta = await readMeta(read, size)
  return meta ? (['Exif', 'mime'] as const).flatMap(type => itemsOfType(meta, type).map(({ id, packed }) => ({ type, packed, extents: extentsOf(meta, id) }))) : []
}

const primaryProperties = (meta: Meta): Box[] => {
  const { bytes } = meta
  const pitm = find(meta, 'pitm')
  const iprp = find(meta, 'iprp')
  const ipco = child(bytes, iprp, 'ipco')
  const ipma = child(bytes, iprp, 'ipma')
  if (!pitm || !ipco || !ipma) return []
  const primary = bytes[pitm.start] === 0 ? u16(bytes, pitm.start + 4) : u32(bytes, pitm.start + 4)
  const properties = children(bytes, ipco.start, ipco.end)
  const [version, wide] = [bytes[ipma.start] ?? 0, ((bytes[ipma.start + 3] ?? 0) & 1) === 1]
  const count = u32(bytes, ipma.start + 4) ?? 0
  for (let index = 0, at = ipma.start + 8; index < count && at < ipma.end; index++) {
    const id = version < 1 ? u16(bytes, at) : u32(bytes, at)
    at += version < 1 ? 2 : 4
    const associations = bytes[at] ?? 0
    at += 1
    const indices = Array.from({ length: associations }, (_, each) =>
      wide ? (u16(bytes, at + each * 2) ?? 0) & 0x7fff : (bytes[at + each] ?? 0) & 0x7f)
    at += associations * (wide ? 2 : 1)
    if (id === primary) return indices.flatMap(property => (property > 0 && properties[property - 1] ? [properties[property - 1] as Box] : []))
  }
  return []
}

const sizeOf = async (read: ReadAt, size: number) => {
  const meta = await readMeta(read, size)
  const properties = meta ? primaryProperties(meta) : []
  const ispe = properties.find(box => box.type === 'ispe')
  const irot = properties.find(box => box.type === 'irot')
  if (!meta || !ispe) return null
  const [width, height] = [u32(meta.bytes, ispe.start + 4) ?? 0, u32(meta.bytes, ispe.start + 8) ?? 0]
  return irot && ((meta.bytes[irot.start] ?? 0) & 1) === 1 ? { width: height, height: width } : { width, height }
}

/** A HEIF file's primary image size as displayed, from `ispe` turned by `irot`, or `null`. Never throws. */
export const readHeifSize = (read: ReadAt, size: number): Promise<{ width: number, height: number } | null> =>
  sizeOf(read, size).catch(() => null)

type Enum = { value: number }
type Channel = { id: Enum, width: number, height: number, stride: number, data: Uint8Array }
type Handle = object
type Failure = { code: Enum }

/** The part of libheif's embind module this file calls. */
export type Libheif = {
  heif_error_code: { heif_error_Ok: Enum }
  heif_colorspace: { heif_colorspace_RGB: Enum }
  heif_chroma: { heif_chroma_interleaved_RGBA: Enum }
  heif_channel: { heif_channel_interleaved: Enum }
  heif_context_alloc: () => Handle
  heif_context_free: (context: Handle) => void
  heif_context_read_from_memory: (context: Handle, bytes: Uint8Array) => Failure
  heif_js_context_get_primary_image_handle: (context: Handle) => Handle | Failure | null
  heif_image_handle_get_width: (handle: Handle) => number
  heif_image_handle_get_height: (handle: Handle) => number
  heif_image_handle_release: (handle: Handle) => void
  heif_js_decode_image2: (handle: Handle, colorspace: Enum, chroma: Enum) => Promise<{ image: Handle, channels: Channel[] } | Failure | null>
  heif_image_release: (image: Handle) => void
}

export type Rgba = { width: number, height: number, data: Uint8ClampedArray<ArrayBuffer> }

const failed = (value: object | null): value is Failure | null => !value || 'code' in value

/** The primary image of a HEIF file as RGBA, turned as the container says. `null` over 100 megapixels or when refused. Frees all it made. */
export const decodeRgba = async (lib: Libheif, bytes: Uint8Array): Promise<Rgba | null> => {
  const context = lib.heif_context_alloc()
  let handle: Handle | null = null
  let image: Handle | null = null
  try {
    if (lib.heif_context_read_from_memory(context, bytes).code.value !== lib.heif_error_code.heif_error_Ok.value) return null
    const primary = lib.heif_js_context_get_primary_image_handle(context)
    if (failed(primary)) return null
    handle = primary
    if (lib.heif_image_handle_get_width(handle) * lib.heif_image_handle_get_height(handle) > MAX_PIXELS) return null
    const decoded = await lib.heif_js_decode_image2(handle, lib.heif_colorspace.heif_colorspace_RGB, lib.heif_chroma.heif_chroma_interleaved_RGBA)
    if (failed(decoded)) return null
    image = decoded.image
    const channel = decoded.channels.find(each => each.id.value === lib.heif_channel.heif_channel_interleaved.value)
    if (!channel || channel.width < 1 || channel.height < 1) return null
    const { width, height, stride } = channel
    const data = new Uint8ClampedArray(width * height * 4)
    for (let row = 0; row < height; row++) data.set(channel.data.subarray(row * stride, row * stride + width * 4), row * width * 4)
    return { width, height, data }
  } finally {
    if (image) lib.heif_image_release(image)
    if (handle) lib.heif_image_handle_release(handle)
    lib.heif_context_free(context)
  }
}

// libheif-js's own ESM build, served as is from this origin so it stays a separate, replaceable file (LGPL-3.0).
const DECODER = '/heif/libheif.js'

type Schedule = (run: () => void, ms: number) => () => void

const timer: Schedule = (run, ms) => {
  const id = setTimeout(run, ms)
  return () => clearTimeout(id)
}

/**
 * Holds what `load` answers while it is in use and lets go of it `idleMs` after the last use ended, so a decoder and
 * the memory it grew to can be collected. A use that fails lets go at once; the next use loads again.
 */
export const createIdleCache = <T>(load: () => Promise<T>, idleMs: number, schedule: Schedule = timer) => {
  let held: Promise<T> | null = null
  let busy = 0
  let cancel = () => {}
  return {
    use: async <R>(run: (value: T) => Promise<R>): Promise<R> => {
      cancel()
      busy++
      try {
        return await run(await (held ??= load()))
      } catch (error) {
        held = null
        throw error
      } finally {
        if (--busy === 0) {
          cancel = schedule(() => {
            held = null
          }, idleMs)
        }
      }
    },
    held: () => held !== null,
  }
}

const IDLE_MS = 30_000

const decoder = /* @__PURE__ */ createIdleCache(
  () => (import(/* @vite-ignore */ DECODER) as Promise<{ default: () => Libheif }>).then(module => module.default()),
  IDLE_MS,
)
let last: Promise<unknown> = Promise.resolve()

const decodeOne = async (file: Blob): Promise<ImageBitmap | null> => {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {}
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const rgba = await decoder.use(lib => decodeRgba(lib, bytes))
    return rgba && await createImageBitmap(new ImageData(rgba.data, rgba.width, rgba.height))
  } catch {
    return null
  }
}

/** A HEIF file's primary image: the browser's own decoder, else libheif loaded on first need. One at a time. Worker only. */
export const decodeHeif = (file: Blob): Promise<ImageBitmap | null> => {
  const run = last.then(() => decodeOne(file))
  last = run.catch(() => {})
  return run
}
