import { isPageLost, siteError } from './protocol'

/** The bytes `start` to `end` of the file `reference` names. */
export type Source = (reference: unknown, start: number, end: number, signal?: AbortSignal) => ReadableStream<Uint8Array>

export type Located = {
  locate: () => Promise<{ size: number } | null>
  unlock: (reference: unknown) => Promise<{ size: number }>
  source: () => Promise<Source>
}

const isAbort = (error: unknown, signal?: AbortSignal) =>
  signal?.aborted === true || (error as { name?: unknown } | null)?.name === 'AbortError'

/**
 * Reads a file the agent only locates. The range is clamped to the file's size, and an empty one asks nothing. When the
 * first request fails before any byte arrived, the agent's `unlock` is asked once for a reference to read instead; a
 * second such failure rejects `unavailable`. A failed `unlock` rejects as it failed. A file read whole, to Infinity, has
 * one address only, so its request rejects as it failed.
 */
export const locatedRead = (located: Located, start: number, end: number, signal?: AbortSignal): ReadableStream<Uint8Array> => {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let reference: unknown = null
  let delivered = false
  let unlocked = false
  let from = 0
  let to = 0

  const open = async (next: unknown) => {
    reference = next
    reader = (await located.source())(next, from, to, signal).getReader()
    return reader
  }

  return new ReadableStream<Uint8Array>({
    pull: async controller => {
      if (!reader) {
        const found = await located.locate()
        if (!found) throw siteError('not-found', 'This file is not in the storage.')
        from = Math.min(start, found.size)
        to = Math.min(end, found.size)
        if (from >= to) return controller.close()
        await open(found)
      }
      for (;;) {
        try {
          const next = await (reader ?? await open(reference)).read()
          if (next.done) return controller.close()
          if (next.value.byteLength === 0) continue
          delivered = true
          return controller.enqueue(next.value)
        } catch (error) {
          if (delivered || to === Infinity || isAbort(error, signal) || isPageLost(error)) throw error
          if (unlocked) throw siteError('unavailable', 'The file could not be read.')
          unlocked = true
          reader = null
          await open(await located.unlock(reference))
        }
      }
    },
    cancel: reason => reader?.cancel(reason),
  })
}
