export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>

export type Box = { type: string, start: number, end: number }

const MAX_BOXES = 10_000

export const u16 = (bytes: Uint8Array, at: number) =>
  at >= 0 && at + 2 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getUint16(at) : undefined

export const u32 = (bytes: Uint8Array, at: number) =>
  at >= 0 && at + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(at) : undefined

export const u64 = (bytes: Uint8Array, at: number) => {
  const high = u32(bytes, at)
  const low = u32(bytes, at + 4)
  return high === undefined || low === undefined ? undefined : high * 0x1_0000_0000 + low
}

export const typeOf = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))

/** The box whose header starts at `at` in a buffer that ends at `limit`, `null` when the header does not fit or lies. */
const boxAt = (header: Uint8Array, at: number, limit: number): Box | null => {
  const size32 = u32(header, 0)
  if (size32 === undefined || header.length < 8) return null
  const size = size32 === 1 ? u64(header, 8) : size32 === 0 ? limit - at : size32
  const headerSize = size32 === 1 ? 16 : 8
  if (size === undefined || size < headerSize || at + size > limit) return null
  return { type: typeOf(header, 4), start: at + headerSize, end: at + size }
}

export const children = (bytes: Uint8Array, start: number, end: number): Box[] => {
  const boxes: Box[] = []
  for (let at = start; at + 8 <= end && boxes.length < MAX_BOXES;) {
    const box = boxAt(bytes.subarray(at, at + 16), at, end)
    if (!box) break
    boxes.push(box)
    at = box.end
  }
  return boxes
}

export const child = (bytes: Uint8Array, box: Box | undefined, type: string) =>
  box && children(bytes, box.start, box.end).find(each => each.type === type)

/** The top level boxes one after another, reading only their headers. */
export async function* topBoxes(read: ReadAt, size: number): AsyncGenerator<Box> {
  for (let at = 0, count = 0; at + 8 <= size && count < MAX_BOXES; count++) {
    const box = boxAt(await read(at, Math.min(16, size - at)), at, size)
    if (!box) return
    yield box
    at = box.end
  }
}

/** The body of the first top level box of `type`, reading only the box headers before it. `null` without one or over `max` bytes. */
export const readTopBox = async (read: ReadAt, size: number, type: string, max: number): Promise<Uint8Array | null> => {
  for await (const box of topBoxes(read, size)) {
    if (box.type === type) return box.end - box.start > max ? null : read(box.start, box.end - box.start)
  }
  return null
}
