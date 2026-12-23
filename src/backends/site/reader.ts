import type { SiteAgent } from './agent'

/**
 * Drive's own agent for a provider's `reader`, in a page on the reader's origin: an empty one on FKN's jar, the reader's
 * `page` on the extension. It knows `ping` and `open [url, start, end]`: one GET of `url` for bytes `start` to `end`
 * with the page's cookies, streamed one chunk of at most 1 MiB per `pull`. Only a 206 of exactly that range (by its
 * Content-Range, or by its length where another host does not expose that header), or a 200 of a whole file that is
 * that range, is taken; anything else (another status, an HTML page, a failed request) rejects before the first byte.
 * With `end` Infinity the file is read whole, from 0: no range is asked, and a 200 of as many bytes as it says is taken.
 */
export const readerAgent: SiteAgent = port => {
  const MIB = 1_048_576
  const reads = new Map<number, { opening: Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>, left: number } | null>, rest: Uint8Array | null }>()

  const failure = (message: string, code = 'unavailable') => ({ code, message })

  // Only this agent's own failures carry their words out; anything else says nothing of what it read. A DOMException
  // has a `code` too, a number, and is not one of them.
  const fail = (id: number, error: unknown) => {
    const { code, message } = error as { code?: string, message?: string }
    port.postMessage(typeof code === 'string' && typeof message === 'string'
      ? { id, ok: false, code, message }
      : { id, ok: false, code: 'unavailable', message: 'The file could not be read.' })
  }

  const fetched = async (url: string, start: number, end: number) => {
    const unsized = end === Infinity
    let response: Response
    try {
      response = await fetch(url, { credentials: 'include', ...(unsized ? {} : { headers: { range: `bytes=${start}-${end - 1}` } }) })
    } catch {
      throw failure('The file could not be read.')
    }
    const length = Number(response.headers.get('content-length') ?? Number.NaN)
    const given = response.headers.get('content-range')
    const range = /^bytes (\d+)-(\d+)\//.exec(given ?? '')
    const html = (response.headers.get('content-type') ?? '').includes('text/html')
    // Another host's answer may not expose Content-Range through CORS; its Content-Length is readable there.
    const asked = given === null ? length === end - start : Number(range?.[1]) === start && Number(range?.[2]) === end - 1
    const partial = response.status === 206 && asked
    const whole = response.status === 200 && start === 0 && (unsized || length === end)
    if (html || !(partial || whole) || !response.body) {
      void response.body?.cancel().catch(() => {})
      throw failure(`The file address answered ${response.status}.`, response.status === 429 || response.status >= 500 ? 'busy' : 'unavailable')
    }
    // Without a Content-Length `left` is NaN, which no check below holds against the file.
    return { reader: response.body.getReader(), left: unsized ? length : end - start }
  }

  const open = (id: number, url: string, start: number, end: number) => {
    const opening = start >= end ? Promise.resolve(null) : fetched(url, start, end)
    opening.catch(() => {})
    reads.set(id, { opening, rest: null })
  }

  const pull = async (id: number) => {
    const reading = reads.get(id)
    if (!reading) return
    try {
      const source = await reading.opening
      let chunk = reading.rest
      reading.rest = null
      if (!chunk) {
        const next = source ? await source.reader.read() : { done: true as const, value: undefined }
        if (next.done) {
          if (source && source.left > 0) throw failure('The file ended early.')
          reads.delete(id)
          return port.postMessage({ id, type: 'end' })
        }
        chunk = next.value
        if (!source || chunk.byteLength > source.left) throw failure('The file is longer than asked for.')
        source.left -= chunk.byteLength
      }
      if (chunk.byteLength > MIB) {
        reading.rest = chunk.subarray(MIB)
        chunk = chunk.subarray(0, MIB)
      }
      const data = chunk.slice()
      port.postMessage({ id, type: 'chunk', data }, [data.buffer])
    } catch (error) {
      reads.delete(id)
      void reading.opening.then(source => source?.reader.cancel()).catch(() => {})
      fail(id, error)
    }
  }

  const cancel = (id: number) => {
    const reading = reads.get(id)
    reads.delete(id)
    void reading?.opening.then(source => source?.reader.cancel()).catch(() => {})
  }

  port.onmessage = event => {
    const message = event.data
    if (message.type === 'pull') return void pull(message.id)
    if (message.type === 'cancel') return cancel(message.id)
    if (message.op === 'open') return open(message.id, ...(message.args as [string, number, number]))
    if (message.op === 'ping') return port.postMessage({ id: message.id, ok: true, value: null })
    fail(message.id, failure(`No operation ${message.op}.`))
  }
}
