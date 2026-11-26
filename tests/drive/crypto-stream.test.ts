import { describe, expect, test } from 'vite-plus/test'

import {
  createDecryptedReadable,
  encryptBlobOrStream,
  encryptBytes,
  encryptedSizeForPlaintext,
  GCM_TAG_SIZE,
  generateEncryptionKey,
  HEADER_SIZE,
  plaintextSizeFromCiphertext,
} from '../../src/drive/crypto-stream'
import type { StoredReadable } from '../../src/drive/types'

const wrapBytes = (
  bytes: Uint8Array,
  onSlice?: (start: number, end: number) => void,
): StoredReadable => {
  const make = (s: number, e: number): StoredReadable => {
    const view = bytes.subarray(s, e)
    return {
      size: view.byteLength,
      stream: () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let off = 0; off < view.byteLength; off += 300) {
              controller.enqueue(view.slice(off, off + 300))
            }
            controller.close()
          },
        }),
      arrayBuffer: async () => view.slice().buffer,
      slice: (ns = 0, ne = view.byteLength) => {
        const ss = ns < 0 ? Math.max(0, view.byteLength + ns) : Math.min(view.byteLength, ns)
        const ee = ne < 0 ? Math.max(0, view.byteLength + ne) : Math.min(view.byteLength, ne)
        const absStart = s + ss
        const absEnd = s + Math.max(ss, ee)
        onSlice?.(absStart, absEnd)
        return make(absStart, absEnd)
      },
    }
  }
  return make(0, bytes.byteLength)
}

describe('crypto-stream (DKC1)', () => {
  test('round-trips 0B, small, boundary, and multi-chunk payloads', async () => {
    const key = generateEncryptionKey()
    const chunkSize = 1024
    const sizes = [0, 1, 512, 1024, 1025, 1024 * 3 + 77]

    for (const size of sizes) {
      const plain = new Uint8Array(size)
      for (let i = 0; i < size; i++) plain[i] = (i * 31 + 7) & 0xff

      const cipher = await encryptBytes(plain, key, chunkSize)
      expect(cipher.byteLength).toBe(encryptedSizeForPlaintext(size, chunkSize))
      expect(plaintextSizeFromCiphertext(cipher.byteLength, chunkSize).plaintextSize).toBe(size)

      const decrypted = await createDecryptedReadable(wrapBytes(cipher), key)
      expect(decrypted.size).toBe(size)
      const roundTripped = new Uint8Array(await decrypted.arrayBuffer())
      expect(roundTripped).toEqual(plain)
    }
  })

  test('supports ranged slice() and nested slices fetching only intersecting chunks', async () => {
    const key = generateEncryptionKey()
    const chunkSize = 1024
    const plain = new Uint8Array(chunkSize * 4 + 200)
    for (let i = 0; i < plain.byteLength; i++) plain[i] = i & 0xff

    const cipher = await encryptBytes(plain, key, chunkSize)
    const sliceCalls: Array<[number, number]> = []
    const decrypted = await createDecryptedReadable(wrapBytes(cipher, (s, e) => sliceCalls.push([s, e])), key)

    sliceCalls.length = 0
    // Read exclusively inside chunk 2 (bytes 2048..3071)
    const mid = decrypted.slice(chunkSize * 2 + 50, chunkSize * 2 + 250)
    expect(mid.size).toBe(200)
    const midBytes = new Uint8Array(await mid.arrayBuffer())
    expect(midBytes).toEqual(plain.subarray(chunkSize * 2 + 50, chunkSize * 2 + 250))

    // Should fetch only chunk 2 ciphertext window, NOT chunk 0 or full blob
    const frameSize = chunkSize + GCM_TAG_SIZE
    expect(sliceCalls).toEqual([[HEADER_SIZE + frameSize * 2, HEADER_SIZE + frameSize * 3]])

    // Nested cross-boundary slice across chunk 1 and chunk 2
    const nested = decrypted.slice(chunkSize - 20, chunkSize * 2 + 30).slice(10, 80)
    expect(nested.size).toBe(70)
    expect(new Uint8Array(await nested.arrayBuffer())).toEqual(plain.subarray(chunkSize - 10, chunkSize + 60))

    // Empty slice
    expect(decrypted.slice(100, 100).size).toBe(0)
    expect((await decrypted.slice(100, 100).arrayBuffer()).byteLength).toBe(0)
  })

  test('rejects wrong keys, tampered bytes, reordered chunks, and truncation', async () => {
    const key = generateEncryptionKey()
    const wrongKey = generateEncryptionKey()
    const chunkSize = 1024
    const plain = new Uint8Array(chunkSize * 2 + 50).fill(42)
    const cipher = await encryptBytes(plain, key, chunkSize)

    await expect(
      createDecryptedReadable(wrapBytes(cipher), wrongKey).then((r) => r.arrayBuffer()),
    ).rejects.toThrow(/decryption failed/i)

    // Tamper header magic
    const badMagic = cipher.slice()
    badMagic[0] = (badMagic[0] ?? 0) ^ 1
    await expect(createDecryptedReadable(wrapBytes(badMagic), key)).rejects.toThrow(/header/i)

    // Tamper payload byte
    const badBody = cipher.slice()
    badBody[HEADER_SIZE + 5] = (badBody[HEADER_SIZE + 5] ?? 0) ^ 0xff
    const decBadBody = await createDecryptedReadable(wrapBytes(badBody), key)
    await expect(decBadBody.arrayBuffer()).rejects.toThrow(/decryption failed/i)

    // Reorder chunk 0 and chunk 1
    const frameSize = chunkSize + GCM_TAG_SIZE
    const reordered = cipher.slice()
    const chunk0 = cipher.slice(HEADER_SIZE, HEADER_SIZE + frameSize)
    const chunk1 = cipher.slice(HEADER_SIZE + frameSize, HEADER_SIZE + frameSize * 2)
    reordered.set(chunk1, HEADER_SIZE)
    reordered.set(chunk0, HEADER_SIZE + frameSize)
    const decReordered = await createDecryptedReadable(wrapBytes(reordered), key)
    await expect(decReordered.arrayBuffer()).rejects.toThrow(/decryption failed/i)

    // Truncated stream (missing final chunk) fails authentication on read
    const truncated = cipher.slice(0, HEADER_SIZE + frameSize)
    await expect(
      createDecryptedReadable(wrapBytes(truncated), key).then((r) => r.arrayBuffer()),
    ).rejects.toThrow(/decryption failed|truncated|invalid/i)

    // Spliced invalid trailing length inside frame
    const badLen = cipher.slice(0, HEADER_SIZE + frameSize + 5)
    await expect(createDecryptedReadable(wrapBytes(badLen), key)).rejects.toThrow(/truncated|invalid/i)

    // 0-byte encrypted file must still authenticate chunk 0 on read
    const emptyCipher = await encryptBytes(new Uint8Array(0), key, chunkSize)
    await expect(
      createDecryptedReadable(wrapBytes(emptyCipher), wrongKey).then((r) => r.arrayBuffer()),
    ).rejects.toThrow(/decryption failed/i)
    const tamperedEmpty = emptyCipher.slice()
    tamperedEmpty[HEADER_SIZE] = (tamperedEmpty[HEADER_SIZE] ?? 0) ^ 1
    await expect(
      createDecryptedReadable(wrapBytes(tamperedEmpty), key).then((r) => r.arrayBuffer()),
    ).rejects.toThrow(/decryption failed/i)
  })

  test('enforces declared stream size when encrypting', async () => {
    const key = generateEncryptionKey()
    const shortStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]))
        controller.close()
      },
    })
    const { stream } = encryptBlobOrStream({ stream: shortStream, size: 10 }, key, { chunkSize: 1024 })
    const reader = stream.getReader()
    await expect((async () => {
      while (true) {
        const { done } = await reader.read()
        if (done) break
      }
    })()).rejects.toThrow(/ended before declared byte size/i)
  })
})
