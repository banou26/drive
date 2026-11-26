const KEY = /^[A-Za-z0-9_-]{43}$/

export const toBase64Url = (bytes: Uint8Array): string => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** The 32 bytes of a 43 character base64url key, or `null` when it is not one. */
export const keyBytes = (encoded: string): Uint8Array<ArrayBuffer> | null => {
  if (!KEY.test(encoded)) return null
  try {
    const binary = atob(`${encoded.replaceAll('-', '+').replaceAll('_', '/')}=`)
    const out = new Uint8Array(new ArrayBuffer(binary.length))
    for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index)
    return out
  } catch {
    return null
  }
}

export const copy = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  out.set(bytes)
  return out
}

export const concat = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((sum, part) => sum + part.byteLength, 0)))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

export const readAll = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = stream.getReader()
  const parts: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return concat(parts)
      parts.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

/** Bytes queued from a stream and taken back out in exact lengths. */
export const createQueue = () => {
  const parts: Uint8Array[] = []
  let length = 0
  return {
    length: () => length,
    push: (chunk: Uint8Array) => {
      if (chunk.byteLength === 0) return
      parts.push(chunk)
      length += chunk.byteLength
    },
    take: (size: number): Uint8Array<ArrayBuffer> => {
      const out = new Uint8Array(new ArrayBuffer(size))
      let filled = 0
      while (filled < size) {
        const part = parts[0]
        if (!part) break
        const used = Math.min(part.byteLength, size - filled)
        out.set(part.subarray(0, used), filled)
        filled += used
        if (used === part.byteLength) parts.shift()
        else parts[0] = part.subarray(used)
      }
      length -= filled
      return out
    },
  }
}
