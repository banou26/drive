import { describe, expect, test } from 'vite-plus/test'

import { writeZip } from '../../src/drive/zip'

const readU16 = (buf: Uint8Array, off: number) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint16(off, true)
const readU32 = (buf: Uint8Array, off: number) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(off, true)

const parseStoredZip = (zip: Uint8Array): Map<string, Uint8Array> => {
  const files = new Map<string, Uint8Array>()
  // Locate EOCD
  let eocd = -1
  for (let i = zip.length - 22; i >= 0; i--) {
    if (readU32(zip, i) === 0x06054B50) {
      eocd = i
      break
    }
  }
  expect(eocd).toBeGreaterThan(-1)
  const count = readU16(zip, eocd + 10)
  let cdOffset = readU32(zip, eocd + 16)

  for (let i = 0; i < count; i++) {
    expect(readU32(zip, cdOffset)).toBe(0x02014B50)
    const compSize = readU32(zip, cdOffset + 20)
    const nameLen = readU16(zip, cdOffset + 28)
    const extraLen = readU16(zip, cdOffset + 30)
    const commentLen = readU16(zip, cdOffset + 32)
    const localOff = readU32(zip, cdOffset + 42)
    const name = new TextDecoder().decode(zip.subarray(cdOffset + 46, cdOffset + 46 + nameLen))

    expect(readU32(zip, localOff)).toBe(0x04034B50)
    const lhNameLen = readU16(zip, localOff + 26)
    const lhExtraLen = readU16(zip, localOff + 28)
    const dataStart = localOff + 30 + lhNameLen + lhExtraLen
    files.set(name, zip.subarray(dataStart, dataStart + compSize))

    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

describe('zip writer', () => {
  test('writes valid multi-file archive with UTF-8 paths and empty files', async () => {
    const a = new TextEncoder().encode('hello drive')
    const b = new Uint8Array(0)
    const c = new Uint8Array(200_000).map((_, i) => i % 251)

    const parts: Uint8Array[] = []
    await writeZip(
      [
        { path: 'docs/hello.txt', size: a.length, read: async (off, len) => a.subarray(off, off + len) },
        { path: 'docs/empty.bin', size: b.length, read: async () => b },
        { path: '日本語/data.bin', size: c.length, read: async (off, len) => c.subarray(off, off + len) },
      ],
      async (chunk) => { parts.push(chunk.slice()) },
    )

    const total = parts.reduce((n, p) => n + p.length, 0)
    const combined = new Uint8Array(total)
    let pos = 0
    for (const p of parts) { combined.set(p, pos); pos += p.length }

    const parsed = parseStoredZip(combined)
    expect(Array.from(parsed.keys())).toEqual(['docs/hello.txt', 'docs/empty.bin', '日本語/data.bin'])
    expect(parsed.get('docs/hello.txt')).toEqual(a)
    expect(parsed.get('docs/empty.bin')).toEqual(b)
    expect(parsed.get('日本語/data.bin')).toEqual(c)
  })
})
