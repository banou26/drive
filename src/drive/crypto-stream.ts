import type { PutObjectInput, StoredReadable } from './types'

const MAGIC = new Uint8Array([0x44, 0x4b, 0x43, 0x31]) // "DKC1"
const FORMAT_VERSION = 1
export const HEADER_SIZE = 24
export const DEFAULT_CHUNK_SIZE = 1_048_576
export const MIN_CHUNK_SIZE = 1024
export const MAX_CHUNK_SIZE = 16 * 1024 * 1024
export const GCM_TAG_SIZE = 16

const cryptoError = (code: 'integrity' | 'invalid', message: string): Error =>
  Object.assign(new Error(message), { code })

const KEY_RE = /^[A-Za-z0-9_-]{43}$/

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const fromBase64Url = (encoded: string): Uint8Array<ArrayBuffer> | null => {
  if (!KEY_RE.test(encoded)) return null
  const padLen = (4 - (encoded.length % 4)) % 4
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen)
  try {
    const binary = atob(padded)
    const out = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

const toArrayBufferCopy = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

const importAesKey = async (keyBase64Url: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> => {
  const raw = fromBase64Url(keyBase64Url)
  if (!raw || raw.byteLength !== 32) {
    throw cryptoError('invalid', 'Encryption key must be a 32-byte base64url string')
  }
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [usage])
}

const makeChunkNonce = (prefix: Uint8Array, chunkIndex: number): Uint8Array<ArrayBuffer> => {
  const nonce = toArrayBufferCopy(prefix)
  const hi = Math.floor(chunkIndex / 0x1_0000_0000) >>> 0
  const lo = chunkIndex >>> 0
  const xorBytes = new Uint8Array(8)
  const view = new DataView(xorBytes.buffer)
  view.setUint32(0, hi, false)
  view.setUint32(4, lo, false)
  for (let i = 0; i < 8; i++) {
    nonce[4 + i] = (nonce[4 + i] ?? 0) ^ (xorBytes[i] ?? 0)
  }
  return nonce
}

const makeChunkAad = (chunkIndex: number, isFinal: boolean): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(17)
  const bytes = new Uint8Array(buf)
  const view = new DataView(buf)
  bytes.set(MAGIC, 0)
  bytes[4] = FORMAT_VERSION
  const hi = Math.floor(chunkIndex / 0x1_0000_0000) >>> 0
  const lo = chunkIndex >>> 0
  view.setUint32(5, hi, false)
  view.setUint32(9, lo, false)
  view.setUint32(13, isFinal ? 1 : 0, false)
  return bytes
}

const buildHeader = (chunkSize: number, noncePrefix: Uint8Array): Uint8Array<ArrayBuffer> => {
  const buf = new ArrayBuffer(HEADER_SIZE)
  const bytes = new Uint8Array(buf)
  const view = new DataView(buf)
  bytes.set(MAGIC, 0)
  bytes[4] = FORMAT_VERSION
  view.setUint32(8, chunkSize, false)
  bytes.set(noncePrefix, 12)
  return bytes
}

const parseHeader = (bytes: Uint8Array): { chunkSize: number, noncePrefix: Uint8Array<ArrayBuffer> } => {
  if (bytes.byteLength < HEADER_SIZE) {
    throw cryptoError('integrity', 'Encrypted object header is truncated')
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw cryptoError('integrity', 'Encrypted object has invalid header magic')
  }
  if (bytes[4] !== FORMAT_VERSION) {
    throw cryptoError('integrity', `Unsupported encrypted format version ${bytes[4]}`)
  }
  if (bytes[5] !== 0 || bytes[6] !== 0 || bytes[7] !== 0) {
    throw cryptoError('integrity', 'Encrypted object header reserved flags are invalid')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE)
  const chunkSize = view.getUint32(8, false)
  if (chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw cryptoError('integrity', 'Encrypted object chunk size is out of range')
  }
  return {
    chunkSize,
    noncePrefix: toArrayBufferCopy(bytes.subarray(12, HEADER_SIZE)),
  }
}

/** Generate a 256-bit base64url content encryption key. */
export const generateEncryptionKey = (): string => {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return toBase64Url(bytes)
}

/** Compute the exact byte length produced by DKC1 chunked encryption for a plaintext size. */
export const encryptedSizeForPlaintext = (
  plaintextSize: number,
  chunkSize = DEFAULT_CHUNK_SIZE,
): number => {
  if (!Number.isInteger(plaintextSize) || plaintextSize < 0) {
    throw cryptoError('invalid', 'Plaintext size must be a non-negative integer')
  }
  const chunks = plaintextSize === 0 ? 1 : Math.ceil(plaintextSize / chunkSize)
  return HEADER_SIZE + plaintextSize + chunks * GCM_TAG_SIZE
}

/** Derive and validate plaintext byte size from total DKC1 ciphertext length and chunk size. */
export const plaintextSizeFromCiphertext = (
  ciphertextSize: number,
  chunkSize = DEFAULT_CHUNK_SIZE,
): { plaintextSize: number, chunkCount: number } => {
  if (!Number.isInteger(ciphertextSize) || ciphertextSize < HEADER_SIZE + GCM_TAG_SIZE) {
    throw cryptoError('integrity', 'Encrypted object is too small')
  }
  const bodyLen = ciphertextSize - HEADER_SIZE
  if (bodyLen === GCM_TAG_SIZE) {
    return { plaintextSize: 0, chunkCount: 1 }
  }
  const frameSize = chunkSize + GCM_TAG_SIZE
  const fullChunks = Math.floor((bodyLen - 1) / frameSize)
  const remainder = bodyLen - fullChunks * frameSize
  if (remainder <= GCM_TAG_SIZE) {
    throw cryptoError('integrity', 'Encrypted object framing is truncated or invalid')
  }
  const lastPlain = remainder - GCM_TAG_SIZE
  return {
    plaintextSize: fullChunks * chunkSize + lastPlain,
    chunkCount: fullChunks + 1,
  }
}

/** Encrypt a Blob or sized ReadableStream on the fly without buffering full objects in memory. */
export const encryptBlobOrStream = (
  input: PutObjectInput,
  key: string,
  options: { chunkSize?: number, signal?: AbortSignal } = {},
): { stream: ReadableStream<Uint8Array>, size: number } => {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw cryptoError('invalid', 'Encryption chunk size is out of bounds')
  }

  const totalPlain = input instanceof Blob ? input.size : input.size
  const expectedEncryptedSize = encryptedSizeForPlaintext(totalPlain, chunkSize)
  const noncePrefix = new Uint8Array(12)
  crypto.getRandomValues(noncePrefix)

  let keyPromise: Promise<CryptoKey> | null = null
  const getKey = () => {
    keyPromise ??= importAesKey(key, 'encrypt')
    return keyPromise
  }

  const sourceStream = input instanceof Blob ? input.stream() : input.stream
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  const queue = createByteQueue()
  let eof = false
  let emittedHeader = false
  let chunkIndex = 0
  let plainRead = 0
  let done = false

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) {
        controller.close()
        return
      }
      if (options.signal?.aborted) {
        controller.error(options.signal.reason)
        return
      }
      if (!emittedHeader) {
        emittedHeader = true
        controller.enqueue(buildHeader(chunkSize, noncePrefix))
        return
      }

      try {
        reader ??= sourceStream.getReader()
        while (!eof && queue.length <= chunkSize) {
          const next = await reader.read()
          if (options.signal?.aborted) throw options.signal.reason
          if (next.done) {
            eof = true
            break
          }
          if (next.value && next.value.byteLength > 0) {
            plainRead += next.value.byteLength
            if (plainRead > totalPlain) {
              throw cryptoError('invalid', 'Source stream exceeded declared byte size')
            }
            queue.push(next.value)
          }
        }

        if (eof && plainRead !== totalPlain) {
          throw cryptoError('invalid', 'Source stream ended before declared byte size')
        }

        const aesKey = await getKey()
        if (options.signal?.aborted) throw options.signal.reason

        if (totalPlain === 0) {
          const encrypted = await crypto.subtle.encrypt(
            {
              name: 'AES-GCM',
              iv: makeChunkNonce(noncePrefix, 0),
              additionalData: makeChunkAad(0, true),
            },
            aesKey,
            new ArrayBuffer(0),
          )
          done = true
          controller.enqueue(new Uint8Array(encrypted))
          controller.close()
          return
        }

        const take = Math.min(chunkSize, queue.length)
        const plainChunk = queue.takeArrayBuffer(take)
        const isFinal = eof && queue.length === 0
        const encrypted = await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: makeChunkNonce(noncePrefix, chunkIndex),
            additionalData: makeChunkAad(chunkIndex, isFinal),
          },
          aesKey,
          plainChunk,
        )
        chunkIndex++
        controller.enqueue(new Uint8Array(encrypted))
        if (isFinal) {
          done = true
          controller.close()
        }
      } catch (error) {
        done = true
        await reader?.cancel(error).catch(() => {})
        controller.error(error)
      }
    },
    cancel(reason) {
      done = true
      void reader?.cancel(reason).catch(() => {})
    },
  })

  return { stream, size: expectedEncryptedSize }
}

/** Convenience helper returning the complete DKC1 ciphertext as a single Uint8Array. */
export const encryptBytes = async (
  plain: Uint8Array,
  key: string,
  chunkSize = DEFAULT_CHUNK_SIZE,
): Promise<Uint8Array> => {
  const { stream, size } = encryptBlobOrStream(new Blob([toArrayBufferCopy(plain)]), key, { chunkSize })
  const out = new Uint8Array(size)
  const reader = stream.getReader()
  let offset = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      out.set(value, offset)
      offset += value.byteLength
    }
  }
  return out
}

const createByteQueue = () => {
  let parts: Uint8Array[] = []
  let total = 0

  return {
    get length() {
      return total
    },
    push(chunk: Uint8Array) {
      if (chunk.byteLength === 0) return
      parts.push(chunk)
      total += chunk.byteLength
    },
    takeArrayBuffer(size: number): ArrayBuffer {
      const out = new Uint8Array(new ArrayBuffer(size))
      let filled = 0
      const remaining: Uint8Array[] = []
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        if (!part) continue
        const need = size - filled
        if (part.byteLength <= need) {
          out.set(part, filled)
          filled += part.byteLength
        } else {
          out.set(part.subarray(0, need), filled)
          filled += need
          remaining.push(part.subarray(need))
          for (let j = i + 1; j < parts.length; j++) {
            const tail = parts[j]
            if (tail) remaining.push(tail)
          }
          break
        }
      }
      parts = remaining
      total -= filled
      return out.buffer
    },
  }
}

const readStreamToBytes = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        parts.push(value)
        total += value.byteLength
      }
    }
    const out = new Uint8Array(new ArrayBuffer(total))
    let off = 0
    for (const part of parts) {
      out.set(part, off)
      off += part.byteLength
    }
    return out
  } finally {
    reader.releaseLock()
  }
}

/**
 * Wrap a DKC1-encrypted StoredReadable as a decrypted StoredReadable with full ranged slice() support.
 */
export const createDecryptedReadable = async (
  raw: StoredReadable,
  key: string,
  options: { signal?: AbortSignal } = {},
): Promise<StoredReadable> => {
  if (options.signal?.aborted) throw options.signal.reason
  if (raw.size < HEADER_SIZE + GCM_TAG_SIZE) {
    throw cryptoError('integrity', 'Encrypted object is too small')
  }

  const headerBuf = new Uint8Array(await raw.slice(0, HEADER_SIZE).arrayBuffer())
  if (options.signal?.aborted) throw options.signal.reason
  const { chunkSize, noncePrefix } = parseHeader(headerBuf)
  const { plaintextSize, chunkCount } = plaintextSizeFromCiphertext(raw.size, chunkSize)
  const aesKey = await importAesKey(key, 'decrypt')
  const frameSize = chunkSize + GCM_TAG_SIZE

  const decryptSlice = (start = 0, end = plaintextSize): StoredReadable => {
    const s = start < 0 ? Math.max(0, plaintextSize + start) : Math.min(plaintextSize, start)
    const e = end < 0 ? Math.max(0, plaintextSize + end) : Math.min(plaintextSize, end)
    const sliceLen = Math.max(0, e - s)

    if (sliceLen === 0 && plaintextSize > 0) {
      return {
        size: 0,
        stream: () => new ReadableStream<Uint8Array>({ start(c) { c.close() } }),
        arrayBuffer: async () => new ArrayBuffer(0),
        slice: () => decryptSlice(s, s),
      }
    }

    const firstChunk = plaintextSize === 0 ? 0 : Math.floor(s / chunkSize)
    const lastChunk = plaintextSize === 0 ? 0 : Math.floor((e - 1) / chunkSize)
    const cipherStart = HEADER_SIZE + firstChunk * frameSize
    const cipherEnd = plaintextSize === 0
      ? raw.size
      : Math.min(raw.size, HEADER_SIZE + (lastChunk + 1) * frameSize)

    const makeStream = (): ReadableStream<Uint8Array> => {
      let chunkIdx = firstChunk
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
      const queue = createByteQueue()
      let rawEof = false

      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (chunkIdx > lastChunk) {
            controller.close()
            return
          }
          if (options.signal?.aborted) {
            controller.error(options.signal.reason)
            return
          }

          try {
            reader ??= raw.slice(cipherStart, cipherEnd).stream().getReader()
            const isFinal = chunkIdx === chunkCount - 1
            const expectedCipherLen = isFinal
              ? cipherEnd - (HEADER_SIZE + chunkIdx * frameSize)
              : frameSize

            while (!rawEof && queue.length < expectedCipherLen) {
              const next = await reader.read()
              if (options.signal?.aborted) throw options.signal.reason
              if (next.done) {
                rawEof = true
                break
              }
              if (next.value && next.value.byteLength > 0) {
                queue.push(next.value)
              }
            }

            if (queue.length < expectedCipherLen) {
              throw cryptoError('integrity', 'Encrypted chunk stream ended unexpectedly')
            }

            const cipherChunk = queue.takeArrayBuffer(expectedCipherLen)

            let plainBuf: ArrayBuffer
            try {
              plainBuf = await crypto.subtle.decrypt(
                {
                  name: 'AES-GCM',
                  iv: makeChunkNonce(noncePrefix, chunkIdx),
                  additionalData: makeChunkAad(chunkIdx, isFinal),
                },
                aesKey,
                cipherChunk,
              )
            } catch {
              throw cryptoError('integrity', 'Decryption failed: wrong key or corrupted data')
            }

            const plainChunk = new Uint8Array(plainBuf)
            const chunkPlainStart = chunkIdx * chunkSize
            const trimStart = Math.max(0, s - chunkPlainStart)
            const trimEnd = Math.min(plainChunk.byteLength, e - chunkPlainStart)
            chunkIdx++

            if (chunkIdx > lastChunk && queue.length > 0) {
              throw cryptoError('integrity', 'Unexpected trailing ciphertext bytes')
            }

            const piece = trimStart === 0 && trimEnd === plainChunk.byteLength
              ? plainChunk
              : plainChunk.slice(trimStart, trimEnd)
            if (piece.byteLength > 0) controller.enqueue(piece)
            if (chunkIdx > lastChunk) controller.close()
          } catch (error) {
            await reader?.cancel(error).catch(() => {})
            controller.error(error)
          }
        },
        cancel(reason) {
          void reader?.cancel(reason).catch(() => {})
        },
      })
    }

    return {
      size: sliceLen,
      stream: makeStream,
      arrayBuffer: async () => {
        const bytes = await readStreamToBytes(makeStream())
        return bytes.buffer
      },
      slice: (subStart = 0, subEnd = sliceLen) => {
        const ss = subStart < 0 ? Math.max(0, sliceLen + subStart) : Math.min(sliceLen, subStart)
        const se = subEnd < 0 ? Math.max(0, sliceLen + subEnd) : Math.min(sliceLen, subEnd)
        return decryptSlice(s + ss, Math.max(s + ss, s + se))
      },
    }
  }

  return decryptSlice(0, plaintextSize)
}
