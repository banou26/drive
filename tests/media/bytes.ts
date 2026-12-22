// Small media files built by hand, so each test names exactly the bytes it reads.

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0))

const u16 = (value: number, little: boolean) => (little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff])
const u32 = (value: number, little: boolean) => {
  const big = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
  return little ? big.reverse() : big
}

export type Tag = { tag: number, type: number, count: number, data: number[] }

export const asciiTag = (tag: number, text: string): Tag => ({ tag, type: 2, count: text.length + 1, data: [...ascii(text), 0] })
export const shortTag = (tag: number, value: number, little: boolean): Tag => ({ tag, type: 3, count: 1, data: [...u16(value, little), 0, 0] })
export const rationalTag = (tag: number, values: Array<[number, number]>, little: boolean): Tag =>
  ({ tag, type: 5, count: values.length, data: values.flatMap(([top, bottom]) => [...u32(top, little), ...u32(bottom, little)]) })

/** A TIFF block: IFD0, an EXIF IFD and a GPS IFD, each with the tags given, out of line values after them, all behind `pixels` bytes. */
export const tiff = (little: boolean, ifds: { root: Tag[], exif?: Tag[], gps?: Tag[] }, pixels = 0): number[] => {
  const tables: Array<{ name: string, tags: Tag[] }> = [{ name: 'root', tags: [...ifds.root] }]
  if (ifds.exif) tables.push({ name: 'exif', tags: ifds.exif })
  if (ifds.gps) tables.push({ name: 'gps', tags: ifds.gps })
  if (ifds.exif) tables[0]!.tags.push({ tag: 0x8769, type: 4, count: 1, data: [] })
  if (ifds.gps) tables[0]!.tags.push({ tag: 0x8825, type: 4, count: 1, data: [] })
  const sizeOf = (tags: Tag[]) => 2 + tags.length * 12 + 4
  const starts: Record<string, number> = {}
  let at = 8 + pixels
  for (const table of tables) {
    starts[table.name] = at
    at += sizeOf(table.tags)
  }
  const extra: number[] = []
  const out: number[] = [...(little ? ascii('II') : ascii('MM')), ...u16(42, little), ...u32(8 + pixels, little), ...Array<number>(pixels).fill(9)]
  for (const table of tables) {
    out.push(...u16(table.tags.length, little))
    for (const tag of table.tags) {
      const pointer = tag.tag === 0x8769 ? starts.exif : tag.tag === 0x8825 ? starts.gps : undefined
      const data = pointer === undefined ? tag.data : u32(pointer, little)
      out.push(...u16(tag.tag, little), ...u16(tag.type, little), ...u32(tag.count, little))
      if (data.length <= 4) out.push(...data, ...Array(4 - data.length).fill(0))
      else {
        out.push(...u32(at + extra.length, little))
        extra.push(...data)
      }
    }
    out.push(...u32(0, little))
  }
  return [...out, ...extra]
}

/** A JPEG whose first segment is APP1 with the TIFF block, then a little image data. */
export const jpeg = (tiffBytes: number[] = []): Uint8Array<ArrayBuffer> => {
  const app1 = tiffBytes.length > 0 ? [0xff, 0xe1, ...u16(tiffBytes.length + 8, false), ...ascii('Exif'), 0, 0, ...tiffBytes] : []
  return new Uint8Array([0xff, 0xd8, ...app1, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9])
}

/** A PNG signature and IHDR naming its size, enough for the sniffer and the fake decoder. */
export const png = (width: number, height: number, pad = 0): Uint8Array<ArrayBuffer> =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, ...ascii('IHDR'), ...u32(width, false), ...u32(height, false), ...Array(pad).fill(7)])

/** One ISO BMFF box. */
export const box = (type: string, ...body: Array<number[] | Uint8Array>): number[] => {
  const content = body.flatMap(part => Array.from(part))
  return [...u32(content.length + 8, false), ...ascii(type), ...content]
}

/** A box header with a 64 bit size and no body: what an `mdat` of `size` bytes declares. */
export const largeHeader = (type: string, size: number): number[] =>
  [...u32(1, false), ...ascii(type), ...u32(Math.floor(size / 0x1_0000_0000), false), ...u32(size >>> 0, false)]

export const be32 = (value: number) => u32(value, false)
export const be64 = (value: number) => [...u32(Math.floor(value / 0x1_0000_0000), false), ...u32(value >>> 0, false)]
