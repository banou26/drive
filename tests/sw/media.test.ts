// Media is served inline, so the worker answers only the window that opened a token, only into a media element or a
// fetch, only types that never run, and asks a page to open its tokens again after the browser restarted the worker.
import type { ByteSource } from '../../src/backends/port'
import type { InlineType } from '../../src/domain/sniff'
import type { FromWorker } from '../../src/sw/protocol'
import type { StreamRequest } from '../../src/sw/streams'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { FKN_BACKEND } from '../../src/domain/types'
import { createStreams } from '../../src/sw/streams'
import { mediaWith } from '../../src/transfer/media'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'

const ORIGIN = 'https://drive.localhost'
const MIB = 1_048_576
const SIZE = 5 * MIB
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

const byteAt = (index: number) => (index * 7 + (index >>> 16)) & 0xff

const patterned = (size: number): ByteSource => ({
  size,
  read: (start, end) => {
    let at = start
    return new ReadableStream<Uint8Array>({
      pull: controller => {
        if (at >= end) return controller.close()
        const next = Math.min(end, at + 64 * 1024)
        const chunk = new Uint8Array(next - at)
        for (let index = 0; index < chunk.length; index++) chunk[index] = byteAt(at + index)
        controller.enqueue(chunk)
        at = next
      },
    }, { highWaterMark: 0 })
  },
})

/** The body, refusing to hold more than `limit` bytes. */
const bodyOf = async (response: Response | null | undefined, limit = 6 * MIB): Promise<Uint8Array> => {
  const reader = response!.body!.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (let step = 0; step < 100_000; step++) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel()
      throw new Error(`The body is over ${limit} bytes.`)
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  return bytes
}

const firstDifference = (bytes: Uint8Array, start: number, expected = byteAt): number => {
  for (let index = 0; index < bytes.length; index++) if (bytes[index] !== expected(start + index)) return index
  return -1
}

const rig = (lostMs?: number) => {
  const windows = new Map<string, (message: unknown) => void>()
  const lost: unknown[] = []
  const make = () => createStreams({ lostMs, post: (clientId, message) => {
    lost.push(message)
    windows.get(clientId)?.(message)
  } })
  let streams = make()
  const media = mediaWith({
    worker: async () => ({
      postMessage: (message, transfer) => streams.handle(message, transfer[0] as MessagePort | undefined, 'tab'),
    }),
    listen: receive => {
      windows.set('tab', receive)
    },
  })
  const get = (url: string, request: Partial<StreamRequest> = {}) =>
    streams.respond({ url: `${ORIGIN}${url}`, range: null, clientId: 'tab', destination: 'video', ...request })
  return { media, get, lost, restart: () => (streams = make()), streams: () => streams }
}

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve))
}

const COMMON = {
  'accept-ranges': 'bytes',
  'cache-control': 'no-store',
  'content-security-policy': 'default-src \'none\'; sandbox',
  'content-type': 'audio/ogg',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}

describe('the media route', () => {
  test('no Range answers the whole body, bytes exact, with the exact headers', async () => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(SIZE), 'audio/ogg')
    expect(url).toMatch(/^\/__media\/[0-9a-f-]{36}$/)
    const response = await get(url)
    expect(response?.status).toBe(200)
    expect(Object.fromEntries(response?.headers ?? [])).toEqual({ ...COMMON, 'content-length': String(SIZE) })
    const bytes = await bodyOf(response)
    expect(bytes.byteLength).toBe(SIZE)
    expect(firstDifference(bytes, 0)).toBe(-1)
    close()
  })

  test.for([
    ['a middle range', 'bytes=1000-2000999', 1_000, 2_001_000],
    ['a suffix range', 'bytes=-100', SIZE - 100, SIZE],
    ['an open-ended range', 'bytes=5000000-', 5_000_000, SIZE],
  ] as const)('%s answers 206 with exactly its bytes', async ([, range, start, end]) => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(SIZE), 'audio/ogg')
    const response = await get(url, { range })
    expect(response?.status).toBe(206)
    expect(Object.fromEntries(response?.headers ?? [])).toEqual({
      ...COMMON,
      'content-length': String(end - start),
      'content-range': `bytes ${start}-${end - 1}/${SIZE}`,
    })
    const bytes = await bodyOf(response)
    expect(bytes.byteLength).toBe(end - start)
    expect(firstDifference(bytes, start)).toBe(-1)
    close()
  })

  test('a range past the end answers 416 with the size', async () => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(SIZE), 'audio/ogg')
    const response = await get(url, { range: `bytes=${SIZE}-` })
    expect(response?.status).toBe(416)
    expect(Object.fromEntries(response?.headers ?? [])).toEqual({
      ...COMMON,
      'content-length': '0',
      'content-range': `bytes */${SIZE}`,
    })
    close()
  })

  test('two overlapping ranges at once are both exact', async () => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(SIZE), 'audio/ogg')
    const [first, second] = await Promise.all([get(url, { range: 'bytes=0-3000000' }), get(url, { range: 'bytes=1000000-4999999' })])
    const [a, b] = await Promise.all([bodyOf(first), bodyOf(second)])
    expect([a.byteLength, b.byteLength]).toEqual([3_000_001, 4_000_000])
    expect(firstDifference(a, 0)).toBe(-1)
    expect(firstDifference(b, 1_000_000)).toBe(-1)
    close()
  })

  test('a request from another window is 404', async () => {
    const { media, get } = rig(20)
    const { url, close } = await media(patterned(10), 'audio/ogg')
    expect((await get(url, { clientId: 'other' }))?.status).toBe(404)
    expect((await get(url, { clientId: '' }))?.status).toBe(404)
    expect((await get(url))?.status).toBe(200)
    close()
  })

  test.for(['document', 'iframe', 'embed', 'object', 'frame', 'script', 'style'])('destination %j is 403', async destination => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(10), 'image/png')
    expect((await get(url, { destination }))?.status).toBe(403)
    close()
  })

  test.for(['', 'image', 'audio', 'video'])('destination %j is served', async destination => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(10), 'image/png')
    const response = await get(url, { destination })
    expect(response?.status).toBe(200)
    expect(firstDifference(await bodyOf(response), 0)).toBe(-1)
    close()
  })

  test.for(['video/mp4', 'video/webm', 'video/x-matroska'])('serves %s video bytes for native fallback playback', async mime => {
    const { media, get } = rig()
    const { url, close } = await media(patterned(100), mime as 'video/mp4' | 'video/webm' | 'video/x-matroska')
    const response = await get(url, { range: 'bytes=10-29', destination: 'video' })
    expect(response?.status).toBe(206)
    expect(response?.headers.get('content-type')).toBe(mime)
    expect(firstDifference(await bodyOf(response), 10)).toBe(-1)
    close()
  })

  test.for(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', ''])('open as %j is ignored', async mime => {
    const streams = createStreams()
    const { port1, port2 } = new MessageChannel()
    const seen: FromWorker[] = []
    port1.onmessage = (event: MessageEvent<FromWorker>) => seen.push(event.data)
    streams.handle({ type: 'open', token: 't', route: 'media', mime: mime as InlineType, size: 3 }, port2, 'tab')
    const response = await streams.respond({ url: `${ORIGIN}/__media/t`, range: null, clientId: 'tab', destination: '' })
    expect(response?.status).toBe(404)
    await turns(5)
    expect(seen).toEqual([])
    port1.close()
  })

  test('a media open from no window is ignored', async () => {
    const streams = createStreams()
    const { port1, port2 } = new MessageChannel()
    streams.handle({ type: 'open', token: 't', route: 'media', mime: 'image/png', size: 3 }, port2)
    expect((await streams.respond({ url: `${ORIGIN}/__media/t`, range: null, clientId: '', destination: '' }))?.status).toBe(404)
    port1.close()
  })

  test('after close the url is 404', async () => {
    const { media, get, lost } = rig(20)
    const { url, close } = await media(patterned(10), 'audio/ogg')
    expect((await get(url))?.status).toBe(200)
    close()
    expect((await get(url))?.status).toBe(404)
    expect(lost).toHaveLength(1)
  })

  test('a closed port ends its token', async () => {
    const streams = createStreams()
    const { port1, port2 } = new MessageChannel()
    streams.handle({ type: 'open', token: 't', route: 'media', mime: 'image/png', size: 3 }, port2, 'tab')
    const ask = () => streams.respond({ url: `${ORIGIN}/__media/t`, range: null, clientId: 'tab', destination: '' })
    const first = await ask()
    expect(first?.status).toBe(200)
    await first?.body?.cancel()
    port1.close()
    let status = 200
    for (let step = 0; step < 200 && status === 200; step++) {
      await turns(1)
      status = (await ask())?.status ?? 0
    }
    expect(status).toBe(404)
  })
})

describe('a restarted worker', () => {
  test('asks the window for a token it lost, and serves it once the page opens it again', async () => {
    const { media, get, lost, restart } = rig()
    const { url, close } = await media(patterned(SIZE), 'audio/ogg')
    const before = await get(url, { range: 'bytes=0-9' })
    expect(before?.status).toBe(206)
    await before?.body?.cancel()
    restart()
    const [first, second] = await Promise.all([get(url, { range: 'bytes=4000000-' }), get(url, { range: 'bytes=-10' })])
    expect(lost).toEqual([{ type: 'lost', token: url.split('/').at(-1) }])
    expect([first?.status, second?.status]).toEqual([206, 206])
    expect(firstDifference(await bodyOf(first), 4_000_000)).toBe(-1)
    expect(firstDifference(await bodyOf(second), SIZE - 10)).toBe(-1)
    close()
  })

  test('answers 404 when no window opens the token within the wait', async () => {
    const { get, lost } = rig(30)
    const asked = Date.now()
    expect((await get('/__media/gone'))?.status).toBe(404)
    expect(Date.now() - asked).toBeGreaterThanOrEqual(25)
    expect(lost).toEqual([{ type: 'lost', token: 'gone' }])
  })

  test('a token from another window is not opened again', async () => {
    const { media, get, lost, restart } = rig(30)
    const { url, close } = await media(patterned(10), 'audio/ogg')
    restart()
    expect((await get(url, { clientId: 'other' }))?.status).toBe(404)
    expect(lost).toHaveLength(1)
    close()
  })
})

describe('a 5 GiB object through the media route', () => {
  test('far ranges are exact and only their bytes are read', async () => {
    const server = createFakeServer()
    const device = createFakePlatform(server, { account: 'alice' })
    const size = 5 * 2 ** 30
    const head = Uint8Array.from('RIFF\x00\x00\x00\x00WAVEfmt ', char => char.charCodeAt(0))
    const locator = await server.seedObject({ owner: 'alice', size, key: KEY, head, counted: false })
    const opened = await createFknBackend(device.objects).open({ backendId: FKN_BACKEND, locator, encrypted: true, storedSize: 0 }, KEY)
    let produced = 0
    const counting: ByteSource = {
      size: opened.size,
      read: (start, end, signal) => opened.read(start, end, signal).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          produced += chunk.byteLength
          controller.enqueue(chunk)
        },
      })),
    }
    const expected = (offset: number) => (offset < head.length ? head[offset]! : offset % 251)
    const { media, get } = rig()
    const { url, close } = await media(counting, 'audio/wav')
    for (const start of [0, 2 ** 31 + 5, 2 ** 32 + 7, size - 100]) {
      const response = await get(url, { range: `bytes=${start}-${start + 99}` })
      expect(response?.status).toBe(206)
      expect(response?.headers.get('content-range')).toBe(`bytes ${start}-${start + 99}/${size}`)
      const bytes = await bodyOf(response, MIB)
      expect(bytes.byteLength).toBe(100)
      expect(firstDifference(bytes, start, expected)).toBe(-1)
    }
    expect(produced).toBe(400)
    close()
  })
})
