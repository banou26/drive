import type { ToPort } from '../sw/protocol'

const MAX_CHUNK = 1_048_576

type Open = (start: number, end: number | null, signal: AbortSignal) => ReadableStream<Uint8Array>

type Reading = { reader: ReadableStreamDefaultReader<Uint8Array>, rest: Uint8Array | null, abort: AbortController }

/** What the page sent for one `pull`; `null` when the request was gone by then. */
export type Sent = 'chunk' | 'end' | 'error' | null

/** The page half of the worker's `read`, `pull` and `cancel`: one reader per request id, chunks of at most 1 MiB. */
export type Serving = {
  read: (id: number, start: number, end: number | null) => void
  pull: (id: number) => Promise<Sent>
  cancel: (id: number, reason?: unknown) => void
  close: (reason?: unknown) => void
}

const owned = (chunk: Uint8Array) => chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength

export const serve = (port: { postMessage: (message: ToPort, transfer: Transferable[]) => void }, open: Open): Serving => {
  const readings = new Map<number, Reading>()

  const cancel = (id: number, reason?: unknown) => {
    const reading = readings.get(id)
    if (!reading) return
    readings.delete(id)
    reading.abort.abort(reason)
    void reading.reader.cancel(reason).catch(() => {})
  }

  const pull = async (id: number): Promise<Sent> => {
    const reading = readings.get(id)
    if (!reading) return null
    try {
      let chunk = reading.rest
      reading.rest = null
      if (!chunk) {
        const next = await reading.reader.read()
        if (readings.get(id) !== reading) return null
        if (next.done) {
          readings.delete(id)
          port.postMessage({ type: 'end', id }, [])
          return 'end'
        }
        chunk = next.value
      }
      if (chunk.byteLength > MAX_CHUNK) {
        reading.rest = chunk.subarray(MAX_CHUNK)
        chunk = chunk.subarray(0, MAX_CHUNK)
      }
      const data = owned(chunk) ? chunk : chunk.slice()
      port.postMessage({ type: 'chunk', id, data }, [data.buffer])
      return 'chunk'
    } catch {
      if (readings.get(id) !== reading) return null
      cancel(id)
      port.postMessage({ type: 'error', id }, [])
      return 'error'
    }
  }

  return {
    read: (id, start, end) => {
      if (readings.has(id)) return
      const abort = new AbortController()
      readings.set(id, { reader: open(start, end, abort.signal).getReader(), rest: null, abort })
    },
    pull,
    cancel,
    close: reason => {
      for (const id of [...readings.keys()]) cancel(id, reason)
    },
  }
}
