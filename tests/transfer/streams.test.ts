// A download is the page and the worker talking over one port, so both halves run here together, the real way.
import type { FromWorker, ToPort } from '../../src/sw/protocol'
import type { DownloadHost, DownloadSource } from '../../src/transfer/streams'

import { describe, expect, test } from 'vite-plus/test'

import { createStreams } from '../../src/sw/streams'
import { downloadWith, isDownloadError } from '../../src/transfer/streams'

const MIB = 1_048_576

const byteAt = (index: number) => (index * 7 + (index >>> 16)) & 0xff

const patterned = (sizes: number[]): DownloadSource & { aborted: () => boolean, cancelled: Promise<void> } => {
  let offset = 0
  let next = 0
  let signal: AbortSignal | null = null
  let markCancelled = () => {}
  const cancelled = new Promise<void>(resolve => {
    markCancelled = resolve
  })
  return {
    size: sizes.reduce((sum, size) => sum + size, 0),
    aborted: () => signal?.aborted ?? false,
    cancelled,
    read: given => {
      signal = given
      return new ReadableStream<Uint8Array>({
        pull: controller => {
          const size = sizes[next++]
          if (size === undefined) return controller.close()
          controller.enqueue(Uint8Array.from({ length: size }, (_, index) => byteAt(offset + index)))
          offset += size
        },
        cancel: () => markCancelled(),
      }, { highWaterMark: 0 })
    },
  }
}

const rig = () => {
  const streams = createStreams()
  let pulls = 0
  let chunks = 0
  let outstanding = 0
  let most = 0
  let early = 0
  let withheld: FromWorker[] | null = null
  let forward: (message: FromWorker) => void = () => {}
  const urls: string[] = []
  let respond: (response: Response) => void = () => {}
  const response = new Promise<Response>(resolve => {
    respond = resolve
  })
  const host: DownloadHost = {
    worker: async () => ({
      postMessage: (message, transfer) => {
        const port = transfer[0] as MessagePort | undefined
        if (port) {
          const post = port.postMessage.bind(port)
          forward = (sent: FromWorker) => {
            if (sent.type === 'pull') {
              pulls++
              outstanding++
              most = Math.max(most, outstanding)
            }
            post(sent)
          }
          port.postMessage = (sent: FromWorker) => {
            if (sent.type === 'pull' && withheld) withheld.push(sent)
            else forward(sent)
          }
          port.addEventListener('message', (event: MessageEvent<ToPort>) => {
            if (event.data.type !== 'chunk' && event.data.type !== 'end') return
            if (event.data.type === 'chunk') chunks++
            outstanding--
            if (chunks > pulls) early++
          })
        }
        streams.handle(message, port)
      },
    }),
    start: url => {
      urls.push(url)
      void streams.respond({ url: `https://drive.localhost${url}`, range: null, clientId: 'tab', destination: 'iframe' })
        ?.then(respond)
      return () => {}
    },
  }
  return {
    streams,
    download: downloadWith(host),
    response,
    urls,
    counts: () => ({ pulls, chunks, most, early }),
    /** Keeps the worker's pulls from the page until the function it answers is called. */
    withhold: () => {
      withheld = []
      return () => {
        const held = withheld ?? []
        withheld = null
        for (const message of held) forward(message)
      }
    },
  }
}

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve))
}

const firstDifference = (bytes: Uint8Array): number => {
  for (let index = 0; index < bytes.length; index++) if (bytes[index] !== byteAt(index)) return index
  return -1
}

describe('a download through the worker', () => {
  test('5 MiB arrive intact, one pull at a time, a large chunk split to 1 MiB', async () => {
    const { download, response, counts } = rig()
    const sizes = [3 * MIB, ...Array.from({ length: 32 }, () => 64 * 1024)]
    const source = patterned(sizes)
    const done = download('big.bin', source)
    const body = (await response).body!.getReader()
    const received = new Uint8Array(5 * MIB)
    let at = 0
    let parts = 0
    for (let step = 0; step < 1_000; step++) {
      const { done: ended, value } = await body.read()
      if (ended) break
      expect(value.byteLength).toBeLessThanOrEqual(MIB)
      received.set(value, at)
      at += value.byteLength
      parts++
      expect(counts().pulls).toBeLessThanOrEqual(parts + 2)
    }
    await done
    expect(at).toBe(5 * MIB)
    expect(firstDifference(received)).toBe(-1)
    expect(parts).toBe(3 + 32)
    expect(counts().most).toBe(1)
    expect(counts().early).toBe(0)
    expect(counts().chunks).toBe(parts)
  })

  test('the page sends nothing the worker did not pull', async () => {
    const { download, response, counts, withhold } = rig()
    const release = withhold()
    let reads = 0
    const done = download('a.bin', {
      size: 20 * 1024,
      read: () => new ReadableStream<Uint8Array>({
        pull: controller => {
          if (reads++ === 20) return controller.close()
          controller.enqueue(new Uint8Array(1024).fill(reads))
        },
      }, { highWaterMark: 0 }),
    })
    const answer = await response
    await turns(100)
    expect(counts().chunks).toBe(0)
    expect(reads).toBe(0)
    release()
    expect((await answer.arrayBuffer()).byteLength).toBe(20 * 1024)
    await done
    expect(counts().early).toBe(0)
  })

  test('the response carries the name and the length', async () => {
    const { download, response } = rig()
    const done = download('résumé "final".pdf', patterned([5]))
    const answer = await response
    expect(answer.headers.get('content-length')).toBe('5')
    expect(answer.headers.get('content-disposition'))
      .toBe('attachment; filename="r_sum_ _final_.pdf"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9%20%22final%22.pdf')
    expect((await answer.arrayBuffer()).byteLength).toBe(5)
    await done
  })

  test('an empty file downloads as an empty body', async () => {
    const { download, response } = rig()
    const done = download('empty.txt', patterned([]))
    expect((await (await response).arrayBuffer()).byteLength).toBe(0)
    await done
  })

  test('cancelling the body aborts the source and rejects as cancelled', async () => {
    const { download, response } = rig()
    const source = patterned(Array.from({ length: 100 }, () => 1024))
    const done = download('a.bin', source)
    done.catch(() => {})
    const body = (await response).body!.getReader()
    await body.read()
    await body.read()
    await body.cancel()
    const error = await done.catch((caught: unknown) => caught)
    expect(isDownloadError(error) && error.code).toBe('cancelled')
    await source.cancelled
    expect(source.aborted()).toBe(true)
  })

  test('a source that fails errors the body and rejects as failed', async () => {
    const { download, response } = rig()
    let sent = 0
    const done = download('a.bin', {
      size: null,
      read: () => new ReadableStream<Uint8Array>({
        pull: controller => {
          if (sent++ === 1) return controller.error(new Error('gone'))
          controller.enqueue(new Uint8Array(4))
        },
      }, { highWaterMark: 0 }),
    })
    done.catch(() => {})
    const answer = await response
    expect(answer.headers.has('content-length')).toBe(false)
    await expect(answer.arrayBuffer()).rejects.toThrow()
    const error = await done.catch((caught: unknown) => caught)
    expect(isDownloadError(error) && error.code).toBe('failed')
  })

  test('the token answers its one request, a second is 404', async () => {
    const { download, response, streams, urls } = rig()
    const done = download('a.txt', patterned([3]))
    const answer = await response
    expect(urls).toEqual([expect.stringMatching(/^\/__dl\/[0-9a-f-]{36}\/a\.txt$/)])
    const again = await streams.respond({ url: `https://drive.localhost${urls[0]}`, range: null, clientId: 't', destination: '' })
    expect(again?.status).toBe(404)
    await answer.arrayBuffer()
    await done
  })

  test('no worker rejects with the error the UI shows as a reload', async () => {
    const download = downloadWith({ worker: async () => null, start: () => () => {} })
    const error = await download('a', patterned([1])).catch((caught: unknown) => caught)
    expect(isDownloadError(error) && error.code).toBe('no-worker')
    expect((error as Error).message).toBe('Reload the page to download.')
  })
})
