// DKC1 bytes already sit in accounts, so the format is pinned by a decoder written here from the spec, not from the code.
import type { Readable } from '../../src/crypto/dkc1'

import { describe, expect, test } from 'vite-plus/test'

import { keyBytes } from '../../src/crypto/bytes'
import {
  cipherSize,
  decrypt,
  derivedKey,
  encrypt,
  encryptBytes,
  HEADER_SIZE,
  newKey,
  plainSize,
  TAG_SIZE,
} from '../../src/crypto/dkc1'

const wrap = (bytes: Uint8Array, onSlice?: (start: number, end: number) => void): Readable => {
  const make = (start: number, end: number): Readable => {
    const view = bytes.subarray(start, end)
    return {
      size: view.byteLength,
      stream: () =>
        new ReadableStream<Uint8Array>({
          start: controller => {
            for (let offset = 0; offset < view.byteLength; offset += 300) controller.enqueue(view.slice(offset, offset + 300))
            controller.close()
          },
        }),
      arrayBuffer: async () => view.slice().buffer,
      slice: (from = 0, to = view.byteLength) => {
        const clamp = (at: number) => (at < 0 ? Math.max(0, view.byteLength + at) : Math.min(view.byteLength, at))
        const a = start + clamp(from)
        const b = start + Math.max(clamp(from), clamp(to))
        onSlice?.(a, b)
        return make(a, b)
      },
    }
  }
  return make(0, bytes.byteLength)
}

const fromKey = (key: string) => Uint8Array.from(atob(`${key.replaceAll('-', '+').replaceAll('_', '/')}=`), char => char.charCodeAt(0))

const decodeBySpec = async (sealed: Uint8Array, key: string): Promise<Uint8Array> => {
  const view = new DataView(sealed.buffer, sealed.byteOffset, sealed.byteLength)
  expect([...sealed.subarray(0, 8)]).toEqual([0x44, 0x4b, 0x43, 0x31, 1, 0, 0, 0])
  const chunkSize = view.getUint32(8, false)
  const prefix = sealed.slice(12, 24)
  const aes = await crypto.subtle.importKey('raw', fromKey(key), 'AES-GCM', false, ['decrypt'])
  const frames: Uint8Array[] = []
  for (let offset = 24; offset < sealed.byteLength; offset += chunkSize + 16) {
    frames.push(sealed.subarray(offset, Math.min(sealed.byteLength, offset + chunkSize + 16)))
  }
  const out: number[] = []
  for (const [index, frame] of frames.entries()) {
    const nonce = prefix.slice()
    nonce[11] = (nonce[11] ?? 0) ^ index
    const aad = new Uint8Array(17)
    aad.set([0x44, 0x4b, 0x43, 0x31, 1])
    new DataView(aad.buffer).setUint32(9, index, false)
    new DataView(aad.buffer).setUint32(13, index === frames.length - 1 ? 1 : 0, false)
    out.push(...new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, aes, frame.slice())))
  }
  return Uint8Array.from(out)
}

const pattern = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 31 + 7) & 0xff)

describe('DKC1', () => {
  test('the bytes follow the documented format', async () => {
    const key = newKey()
    for (const size of [0, 1, 1024, 3 * 1024 + 77]) {
      const plain = pattern(size)
      const sealed = await encryptBytes(plain, key, 1024)
      expect(new DataView(sealed.buffer).getUint32(8, false)).toBe(1024)
      expect(await decodeBySpec(sealed, key)).toEqual(plain)
    }
  })

  test('a derived key is the SHA-256 of the key and the name, so every device makes the same one', async () => {
    const key = newKey()
    const derived = derivedKey(key, 'c1_v_f0123456')
    expect(keyBytes(derived)).toEqual(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${key} c1_v_f0123456`))))
    expect(await decodeBySpec(await encryptBytes(pattern(10), derived), derived)).toEqual(pattern(10))
  })

  test('the default chunk is 1 MiB', async () => {
    const sealed = await encryptBytes(pattern(10), newKey())
    expect(new DataView(sealed.buffer).getUint32(8, false)).toBe(1_048_576)
  })

  test('round-trips empty, small, boundary and multi-chunk payloads', async () => {
    const key = newKey()
    for (const size of [0, 1, 512, 1024, 1025, 1024 * 3 + 77]) {
      const plain = pattern(size)
      const sealed = await encryptBytes(plain, key, 1024)
      expect(sealed.byteLength).toBe(cipherSize(size, 1024))
      expect(plainSize(sealed.byteLength, 1024).size).toBe(size)
      const opened = await decrypt(wrap(sealed), key)
      expect(opened.size).toBe(size)
      expect(new Uint8Array(await opened.arrayBuffer())).toEqual(plain)
    }
  })

  test('a ranged slice fetches only the chunks it covers, and slices nest', async () => {
    const key = newKey()
    const plain = Uint8Array.from({ length: 1024 * 4 + 200 }, (_, index) => index & 0xff)
    const sealed = await encryptBytes(plain, key, 1024)
    const calls: Array<[number, number]> = []
    const opened = await decrypt(wrap(sealed, (start, end) => calls.push([start, end])), key)
    calls.length = 0
    const middle = opened.slice(2048 + 50, 2048 + 250)
    expect(middle.size).toBe(200)
    expect(new Uint8Array(await middle.arrayBuffer())).toEqual(plain.subarray(2048 + 50, 2048 + 250))
    const frame = 1024 + TAG_SIZE
    expect(calls).toEqual([[HEADER_SIZE + frame * 2, HEADER_SIZE + frame * 3]])
    const nested = opened.slice(1024 - 20, 2048 + 30).slice(10, 80)
    expect(nested.size).toBe(70)
    expect(new Uint8Array(await nested.arrayBuffer())).toEqual(plain.subarray(1024 - 10, 1024 + 60))
    expect(opened.slice(100, 100).size).toBe(0)
    expect((await opened.slice(100, 100).arrayBuffer()).byteLength).toBe(0)
    expect(new Uint8Array(await opened.slice(-5).arrayBuffer())).toEqual(plain.subarray(-5))
  })

  test('refuses wrong keys, tampered bytes, reordered chunks and truncation', async () => {
    const key = newKey()
    const wrongKey = newKey()
    const sealed = await encryptBytes(new Uint8Array(1024 * 2 + 50).fill(42), key, 1024)
    const read = async (bytes: Uint8Array, with_ = key) => (await decrypt(wrap(bytes), with_)).arrayBuffer()

    await expect(read(sealed, wrongKey)).rejects.toThrow(/decryption failed/i)

    const badMagic = sealed.slice()
    badMagic[0] = (badMagic[0] ?? 0) ^ 1
    await expect(decrypt(wrap(badMagic), key)).rejects.toThrow(/header/i)

    const badBody = sealed.slice()
    badBody[HEADER_SIZE + 5] = (badBody[HEADER_SIZE + 5] ?? 0) ^ 0xff
    await expect(read(badBody)).rejects.toThrow(/decryption failed/i)

    const frame = 1024 + TAG_SIZE
    const reordered = sealed.slice()
    reordered.set(sealed.slice(HEADER_SIZE + frame, HEADER_SIZE + frame * 2), HEADER_SIZE)
    reordered.set(sealed.slice(HEADER_SIZE, HEADER_SIZE + frame), HEADER_SIZE + frame)
    await expect(read(reordered)).rejects.toThrow(/decryption failed/i)

    await expect(read(sealed.slice(0, HEADER_SIZE + frame))).rejects.toThrow(/decryption failed|truncated|invalid/i)
    await expect(decrypt(wrap(sealed.slice(0, HEADER_SIZE + frame + 5)), key)).rejects.toThrow(/truncated|invalid/i)

    const emptySealed = await encryptBytes(new Uint8Array(0), key, 1024)
    await expect(read(emptySealed, wrongKey)).rejects.toThrow(/decryption failed/i)
    const tamperedEmpty = emptySealed.slice()
    tamperedEmpty[HEADER_SIZE] = (tamperedEmpty[HEADER_SIZE] ?? 0) ^ 1
    await expect(read(tamperedEmpty)).rejects.toThrow(/decryption failed/i)
  })

  test('holds a stream to its declared size', async () => {
    const short = new ReadableStream<Uint8Array>({
      start: controller => {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.close()
      },
    })
    const { stream } = encrypt({ stream: short, size: 10 }, newKey(), { chunkSize: 1024 })
    const reader = stream.getReader()
    const drain = async () => {
      for (let step = 0; step < 10; step++) if ((await reader.read()).done) return
    }
    await expect(drain()).rejects.toThrow(/ended before declared byte size/i)
  })
})
