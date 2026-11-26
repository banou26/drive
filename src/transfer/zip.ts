import type { ByteSource } from '../backends/port'

export type ZipEntry = { path: string, modifiedAt: number, open: () => Promise<ByteSource> }

// Single pass, STORE only: CRC and sizes go in a data descriptor (flags 0x0808, bit 3 and UTF-8 names), ZIP64 at 4 GiB.
const FLAGS = 0x0808
const U32_MAX = 0xFFFFFFFF

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
  return c
})

const crc32 = (state: number, chunk: Uint8Array): number => {
  let c = state
  for (const byte of chunk) c = (CRC_TABLE[(c ^ byte) & 0xFF] ?? 0) ^ (c >>> 8)
  return c
}

const struct = (size: number) => {
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  let at = 0
  return {
    buf,
    u16: (value: number) => {
      view.setUint16(at, value, true)
      at += 2
    },
    u32: (value: number) => {
      view.setUint32(at, value, true)
      at += 4
    },
    u64: (value: number) => {
      view.setBigUint64(at, BigInt(value), true)
      at += 8
    },
    bytes: (bytes: Uint8Array) => {
      buf.set(bytes, at)
      at += bytes.length
    },
  }
}

/** MS-DOS local time and date; anything before 1980 reads as 1980-01-01. */
const dosStamp = (ms: number) => {
  const date = new Date(Math.max(ms, new Date(1980, 0, 1).getTime()))
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: (((date.getFullYear() - 1980) & 0x7F) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

const localHeader = (name: Uint8Array, size: number, stamp: { time: number, day: number }) => {
  const zip64 = size >= U32_MAX
  const header = struct(30 + name.length + (zip64 ? 20 : 0))
  header.u32(0x04034B50)
  header.u16(zip64 ? 45 : 20)
  header.u16(FLAGS)
  header.u16(0)
  header.u16(stamp.time)
  header.u16(stamp.day)
  header.u32(0)
  header.u32(zip64 ? U32_MAX : 0)
  header.u32(zip64 ? U32_MAX : 0)
  header.u16(name.length)
  header.u16(zip64 ? 20 : 0)
  header.bytes(name)
  if (zip64) {
    header.u16(0x0001)
    header.u16(16)
    header.u64(size)
    header.u64(size)
  }
  return header.buf
}

const descriptor = (crc: number, size: number) => {
  const zip64 = size >= U32_MAX
  const out = struct(zip64 ? 24 : 16)
  out.u32(0x08074B50)
  out.u32(crc)
  if (zip64) {
    out.u64(size)
    out.u64(size)
  } else {
    out.u32(size)
    out.u32(size)
  }
  return out.buf
}

const centralRecord = (name: Uint8Array, size: number, crc: number, offset: number, stamp: { time: number, day: number }) => {
  const zip64 = size >= U32_MAX
  const offset64 = offset >= U32_MAX
  const extra = (zip64 ? 16 : 0) + (offset64 ? 8 : 0)
  const record = struct(46 + name.length + (extra ? 4 + extra : 0))
  record.u32(0x02014B50)
  record.u16(45)
  record.u16(zip64 || offset64 ? 45 : 20)
  record.u16(FLAGS)
  record.u16(0)
  record.u16(stamp.time)
  record.u16(stamp.day)
  record.u32(crc)
  record.u32(zip64 ? U32_MAX : size)
  record.u32(zip64 ? U32_MAX : size)
  record.u16(name.length)
  record.u16(extra ? 4 + extra : 0)
  record.u16(0)
  record.u16(0)
  record.u16(0)
  record.u32(0)
  record.u32(offset64 ? U32_MAX : offset)
  record.bytes(name)
  if (extra) {
    record.u16(0x0001)
    record.u16(extra)
    if (zip64) {
      record.u64(size)
      record.u64(size)
    }
    if (offset64) record.u64(offset)
  }
  return record.buf
}

const ending = (count: number, size: number, offset: number, at: number): Uint8Array[] => {
  const parts: Uint8Array[] = []
  if (count >= 0xFFFF || size >= U32_MAX || offset >= U32_MAX) {
    const record = struct(56)
    record.u32(0x06064B50)
    record.u64(44)
    record.u16(45)
    record.u16(45)
    record.u32(0)
    record.u32(0)
    record.u64(count)
    record.u64(count)
    record.u64(size)
    record.u64(offset)
    const locator = struct(20)
    locator.u32(0x07064B50)
    locator.u32(0)
    locator.u64(at)
    locator.u32(1)
    parts.push(record.buf, locator.buf)
  }
  const end = struct(22)
  end.u32(0x06054B50)
  end.u16(0)
  end.u16(0)
  end.u16(Math.min(count, 0xFFFF))
  end.u16(Math.min(count, 0xFFFF))
  end.u32(Math.min(size, U32_MAX))
  end.u32(Math.min(offset, U32_MAX))
  end.u16(0)
  parts.push(end.buf)
  return parts
}

async function* zipParts(entries: readonly ZipEntry[], signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder()
  const central: Uint8Array[] = []
  let offset = 0
  // Counted before the yield, because a consumer may transfer the buffer and detach it.
  const emit = (bytes: Uint8Array) => {
    offset += bytes.length
    return bytes
  }
  for (const entry of entries) {
    signal.throwIfAborted()
    const name = encoder.encode(entry.path.split('/').filter(Boolean).join('/'))
    const stamp = dosStamp(entry.modifiedAt)
    const source = await entry.open()
    signal.throwIfAborted()
    const start = offset
    yield emit(localHeader(name, source.size, stamp))
    const reader = source.read(0, source.size, signal).getReader()
    let crc = 0xFFFFFFFF
    let read = 0
    let finished = false
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        read += next.value.length
        if (read > source.size) throw new Error(`${entry.path} is longer than ${source.size} bytes`)
        crc = crc32(crc, next.value)
        yield emit(next.value)
      }
      finished = true
    } finally {
      if (!finished) void reader.cancel().catch(() => {})
    }
    if (read !== source.size) throw new Error(`short read: ${read}/${source.size} of ${entry.path}`)
    crc = (crc ^ 0xFFFFFFFF) >>> 0
    yield emit(descriptor(crc, source.size))
    central.push(centralRecord(name, source.size, crc, start, stamp))
  }
  const centralOffset = offset
  for (const record of central) yield emit(record)
  for (const part of ending(entries.length, offset - centralOffset, centralOffset, offset)) yield part
}

/** One archive of `entries` in order, written as it is read: each entry is opened only when the archive reaches it. */
export const zipStream = (entries: readonly ZipEntry[], signal: AbortSignal): ReadableStream<Uint8Array> => {
  const parts = zipParts(entries, signal)
  return new ReadableStream<Uint8Array>({
    pull: async controller => {
      const next = await parts.next()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: async () => {
      await parts.return(undefined)
    },
  }, { highWaterMark: 0 })
}
