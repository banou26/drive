import { copy, createQueue, keyBytes, readAll, toBase64Url } from './bytes'
import { createSha256 } from './sha256'

/**
 * DKC1, chunked AES-256-GCM. The byte format is stored in accounts and must never change:
 *   header  24 bytes: "DKC1", version 1, three zero bytes, chunk size (u32 big endian), 12 byte nonce prefix
 *   chunks  each plaintext chunk of `chunkSize` bytes (the last may be shorter, an empty file has one empty chunk)
 *           sealed with a 16 byte tag, nonce = prefix with bytes 4..11 xor the chunk index (u64 big endian),
 *           AAD = "DKC1", version, index (u64 big endian), final flag (u32 big endian)
 */
const MAGIC = new Uint8Array([0x44, 0x4b, 0x43, 0x31])
const VERSION = 1
export const HEADER_SIZE = 24
export const CHUNK_SIZE = 1_048_576
export const MIN_CHUNK_SIZE = 1024
export const MAX_CHUNK_SIZE = 16 * 1024 * 1024
export const TAG_SIZE = 16

/** A plaintext to seal: a Blob, or a stream that delivers exactly `size` bytes. */
export type Plain = Blob | { stream: ReadableStream<Uint8Array>, size: number }

/** Ranged reads of a byte sequence. Negative slice arguments count from the end, as `Blob.slice`. */
export type Readable = {
  size: number
  stream: () => ReadableStream<Uint8Array>
  arrayBuffer: () => Promise<ArrayBuffer>
  slice: (start?: number, end?: number) => Readable
}

const cryptoError = (code: 'integrity' | 'invalid', message: string): Error => Object.assign(new Error(message), { code })

const importKey = async (key: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> => {
  const raw = keyBytes(key)
  if (!raw || raw.byteLength !== 32) throw cryptoError('invalid', 'Encryption key must be a 32-byte base64url string')
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, [usage])
}

const setU64 = (view: DataView, offset: number, value: number) => {
  view.setUint32(offset, Math.floor(value / 0x1_0000_0000) >>> 0, false)
  view.setUint32(offset + 4, value >>> 0, false)
}

const nonceOf = (prefix: Uint8Array, index: number): Uint8Array<ArrayBuffer> => {
  const nonce = copy(prefix)
  const xor = new Uint8Array(8)
  setU64(new DataView(xor.buffer), 0, index)
  for (let at = 0; at < 8; at++) nonce[4 + at] = (nonce[4 + at] ?? 0) ^ (xor[at] ?? 0)
  return nonce
}

const aadOf = (index: number, final: boolean): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(17)
  const view = new DataView(bytes.buffer)
  bytes.set(MAGIC, 0)
  bytes[4] = VERSION
  setU64(view, 5, index)
  view.setUint32(13, final ? 1 : 0, false)
  return bytes
}

const header = (chunkSize: number, prefix: Uint8Array): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(HEADER_SIZE)
  bytes.set(MAGIC, 0)
  bytes[4] = VERSION
  new DataView(bytes.buffer).setUint32(8, chunkSize, false)
  bytes.set(prefix, 12)
  return bytes
}

const parseHeader = (bytes: Uint8Array): { chunkSize: number, prefix: Uint8Array<ArrayBuffer> } => {
  if (bytes.byteLength < HEADER_SIZE) throw cryptoError('integrity', 'Encrypted object header is truncated')
  if (MAGIC.some((byte, at) => bytes[at] !== byte)) throw cryptoError('integrity', 'Encrypted object has invalid header magic')
  if (bytes[4] !== VERSION) throw cryptoError('integrity', `Unsupported encrypted format version ${bytes[4]}`)
  if (bytes[5] !== 0 || bytes[6] !== 0 || bytes[7] !== 0) {
    throw cryptoError('integrity', 'Encrypted object header reserved flags are invalid')
  }
  const chunkSize = new DataView(bytes.buffer, bytes.byteOffset, HEADER_SIZE).getUint32(8, false)
  if (chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw cryptoError('integrity', 'Encrypted object chunk size is out of range')
  }
  return { chunkSize, prefix: copy(bytes.subarray(12, HEADER_SIZE)) }
}

export const newKey = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(32)))

/** A key for what is called `name` that everyone who has `key` makes alike. It does not tell `key`. */
export const derivedKey = (key: string, name: string): string => {
  const hash = createSha256()
  hash.update(new TextEncoder().encode(`${key} ${name}`))
  return toBase64Url(Uint8Array.from(hash.digest().match(/../g) ?? [], byte => Number.parseInt(byte, 16)))
}

/** The exact sealed length of `size` plaintext bytes. */
export const cipherSize = (size: number, chunkSize = CHUNK_SIZE): number => {
  if (!Number.isInteger(size) || size < 0) throw cryptoError('invalid', 'Plaintext size must be a non-negative integer')
  return HEADER_SIZE + size + (size === 0 ? 1 : Math.ceil(size / chunkSize)) * TAG_SIZE
}

/** The plaintext length and chunk count a sealed length frames, or an `integrity` error when it frames none. */
export const plainSize = (sealed: number, chunkSize = CHUNK_SIZE): { size: number, chunks: number } => {
  if (!Number.isInteger(sealed) || sealed < HEADER_SIZE + TAG_SIZE) {
    throw cryptoError('integrity', 'Encrypted object is too small')
  }
  const body = sealed - HEADER_SIZE
  if (body === TAG_SIZE) return { size: 0, chunks: 1 }
  const frame = chunkSize + TAG_SIZE
  const full = Math.floor((body - 1) / frame)
  const rest = body - full * frame
  if (rest <= TAG_SIZE) throw cryptoError('integrity', 'Encrypted object framing is truncated or invalid')
  return { size: full * chunkSize + rest - TAG_SIZE, chunks: full + 1 }
}

/** Seals a plaintext as it streams, never holding more than about two chunks. */
export const encrypt = (
  input: Plain,
  key: string,
  options: { chunkSize?: number, signal?: AbortSignal } = {},
): { stream: ReadableStream<Uint8Array>, size: number } => {
  const chunkSize = options.chunkSize ?? CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
    throw cryptoError('invalid', 'Encryption chunk size is out of bounds')
  }
  const total = input.size
  const size = cipherSize(total, chunkSize)
  const prefix = crypto.getRandomValues(new Uint8Array(12))
  const source = input instanceof Blob ? input.stream() : input.stream
  const queue = createQueue()
  const signal = options.signal
  let aesKey: Promise<CryptoKey> | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let started = false
  let eof = false
  let index = 0
  let read = 0

  const seal = async (plain: Uint8Array<ArrayBuffer>, final: boolean) => {
    aesKey ??= importKey(key, 'encrypt')
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonceOf(prefix, index), additionalData: aadOf(index, final) },
      await aesKey,
      plain,
    )
    index++
    return new Uint8Array(sealed)
  }

  const stream = new ReadableStream<Uint8Array>({
    pull: async controller => {
      if (signal?.aborted) return controller.error(signal.reason)
      if (!started) {
        started = true
        return controller.enqueue(header(chunkSize, prefix))
      }
      try {
        reader ??= source.getReader()
        while (!eof && queue.length() <= chunkSize) {
          const next = await reader.read()
          if (signal?.aborted) throw signal.reason
          if (next.done) eof = true
          else {
            read += next.value.byteLength
            if (read > total) throw cryptoError('invalid', 'Source stream exceeded declared byte size')
            queue.push(next.value)
          }
        }
        if (eof && read !== total) throw cryptoError('invalid', 'Source stream ended before declared byte size')
        const plain = queue.take(Math.min(chunkSize, queue.length()))
        const final = eof && queue.length() === 0
        const sealed = await seal(plain, final)
        if (signal?.aborted) throw signal.reason
        controller.enqueue(sealed)
        if (final) controller.close()
      } catch (error) {
        await reader?.cancel(error).catch(() => {})
        controller.error(error)
      }
    },
    cancel: reason => {
      void reader?.cancel(reason).catch(() => {})
    },
  })
  return { stream, size }
}

export const encryptBytes = async (plain: Uint8Array, key: string, chunkSize = CHUNK_SIZE): Promise<Uint8Array> =>
  readAll(encrypt(new Blob([copy(plain)]), key, { chunkSize }).stream)

const clampTo = (size: number, at: number) => (at < 0 ? Math.max(0, size + at) : Math.min(size, at))

const empty = (): ReadableStream<Uint8Array> => new ReadableStream({ start: controller => controller.close() })

/** Opens a sealed object as its plaintext, with ranged reads that fetch only the chunks they cover. */
export const decrypt = async (raw: Readable, key: string, options: { signal?: AbortSignal } = {}): Promise<Readable> => {
  const signal = options.signal
  if (signal?.aborted) throw signal.reason
  if (raw.size < HEADER_SIZE + TAG_SIZE) throw cryptoError('integrity', 'Encrypted object is too small')
  const head = new Uint8Array(await raw.slice(0, HEADER_SIZE).arrayBuffer())
  if (signal?.aborted) throw signal.reason
  const { chunkSize, prefix } = parseHeader(head)
  const { size: total, chunks } = plainSize(raw.size, chunkSize)
  const aesKey = await importKey(key, 'decrypt')
  const frame = chunkSize + TAG_SIZE

  const open = async (sealed: Uint8Array<ArrayBuffer>, index: number) => {
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: nonceOf(prefix, index), additionalData: aadOf(index, index === chunks - 1) },
        aesKey,
        sealed,
      )
      return new Uint8Array(plain)
    } catch {
      throw cryptoError('integrity', 'Decryption failed: wrong key or corrupted data')
    }
  }

  const range = (start: number, end: number): Readable => {
    const length = Math.max(0, end - start)
    const first = total === 0 ? 0 : Math.floor(start / chunkSize)
    const last = total === 0 ? 0 : Math.floor((end - 1) / chunkSize)
    const cipherEnd = total === 0 ? raw.size : Math.min(raw.size, HEADER_SIZE + (last + 1) * frame)

    const stream = (): ReadableStream<Uint8Array> => {
      if (length === 0 && total > 0) return empty()
      let index = first
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
      let eof = false
      const queue = createQueue()
      return new ReadableStream<Uint8Array>({
        pull: async controller => {
          if (signal?.aborted) return controller.error(signal.reason)
          try {
            reader ??= raw.slice(HEADER_SIZE + first * frame, cipherEnd).stream().getReader()
            const want = index === chunks - 1 ? cipherEnd - (HEADER_SIZE + index * frame) : frame
            while (!eof && queue.length() < want) {
              const next = await reader.read()
              if (signal?.aborted) throw signal.reason
              if (next.done) eof = true
              else queue.push(next.value)
            }
            if (queue.length() < want) throw cryptoError('integrity', 'Encrypted chunk stream ended unexpectedly')
            const plain = await open(queue.take(want), index)
            const offset = index * chunkSize
            index++
            if (index > last && queue.length() > 0) throw cryptoError('integrity', 'Unexpected trailing ciphertext bytes')
            const from = Math.max(0, start - offset)
            const to = Math.min(plain.byteLength, end - offset)
            const piece = from === 0 && to === plain.byteLength ? plain : plain.slice(from, to)
            if (piece.byteLength > 0) controller.enqueue(piece)
            if (index > last) controller.close()
          } catch (error) {
            await reader?.cancel(error).catch(() => {})
            controller.error(error)
          }
        },
        cancel: reason => {
          void reader?.cancel(reason).catch(() => {})
        },
      })
    }

    return {
      size: length,
      stream,
      arrayBuffer: async () => (await readAll(stream())).buffer,
      slice: (from = 0, to = length) => {
        const a = clampTo(length, from)
        return range(start + a, Math.max(start + a, start + clampTo(length, to)))
      },
    }
  }

  return range(0, total)
}
