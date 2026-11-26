// The worker holds no key and no file, so every answer it gives under its prefixes is decided by the token table alone.
import type { FromWorker } from '../../src/sw/protocol'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { disposition, fitName } from '../../src/sw/disposition'
import { createStreams } from '../../src/sw/streams'

const ORIGIN = 'https://drive.localhost'

const request = (path: string) => ({ url: `${ORIGIN}${path}`, range: null, clientId: 'tab', destination: 'iframe' })

const open = (streams: ReturnType<typeof createStreams>, token: string, size: number | null = 3) => {
  const { port1, port2 } = new MessageChannel()
  const seen: FromWorker[] = []
  const ready = new Promise<void>(resolve => {
    port1.onmessage = (event: MessageEvent<FromWorker>) => {
      seen.push(event.data)
      if (event.data.type === 'ready') resolve()
    }
  })
  streams.handle({ type: 'open', token, route: 'dl', name: 'a.txt', size }, port2)
  return { port: port1, seen, ready }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('respond', () => {
  test('answers null outside the two prefixes', () => {
    const streams = createStreams()
    expect(streams.respond(request('/'))).toBe(null)
    expect(streams.respond(request('/assets/index.js'))).toBe(null)
    expect(streams.respond(request('/__dlx/a'))).toBe(null)
  })

  test('an unknown token answers 404', async () => {
    const streams = createStreams()
    expect((await streams.respond(request('/__dl/nope/a.txt')))?.status).toBe(404)
    expect((await streams.respond(request('/__dl/')))?.status).toBe(404)
    expect((await streams.respond({ ...request('/__media/x'), destination: '' }))?.status).toBe(404)
  })

  test('a token answers one request, the second is 404', async () => {
    const streams = createStreams()
    const { port, ready } = open(streams, 't1')
    await ready
    expect((await streams.respond(request('/__dl/t1/a.txt')))?.status).toBe(200)
    expect((await streams.respond(request('/__dl/t1/a.txt')))?.status).toBe(404)
    port.close()
  })

  test('close forgets a token before its request', async () => {
    const streams = createStreams()
    const { port, ready } = open(streams, 't1')
    await ready
    streams.handle({ type: 'close', token: 't1' })
    expect((await streams.respond(request('/__dl/t1/a.txt')))?.status).toBe(404)
    port.close()
  })

  test('the headers are exact, with no length when the size is unknown', async () => {
    const streams = createStreams()
    const known = open(streams, 'k')
    const unknown = open(streams, 'u', null)
    await known.ready
    await unknown.ready
    const response = await streams.respond(request('/__dl/k/a.txt'))
    expect(Object.fromEntries(response?.headers ?? [])).toEqual({
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="a.txt"; filename*=UTF-8\'\'a.txt',
      'content-length': '3',
      'content-security-policy': 'default-src \'none\'; sandbox',
      'content-type': 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    })
    expect((await streams.respond(request('/__dl/u/a.txt')))?.headers.has('content-length')).toBe(false)
    known.port.close()
    unknown.port.close()
  })
})

describe('timers', () => {
  test('a token nobody requested within 30 s is forgotten', async () => {
    vi.useFakeTimers()
    const streams = createStreams()
    streams.handle({ type: 'open', token: 'early', route: 'dl', name: 'b', size: 1 }, new MessageChannel().port2)
    streams.handle({ type: 'open', token: 'late', route: 'dl', name: 'b', size: 1 }, new MessageChannel().port2)
    vi.advanceTimersByTime(29_999)
    expect((await streams.respond(request('/__dl/early/b')))?.status).toBe(200)
    vi.advanceTimersByTime(1)
    expect((await streams.respond(request('/__dl/late/b')))?.status).toBe(404)
  })

  test('a body with no ping for 11 minutes is errored, and a ping keeps it going', async () => {
    vi.useFakeTimers()
    const streams = createStreams()
    const { port2 } = new MessageChannel()
    streams.handle({ type: 'open', token: 't', route: 'dl', name: 'b', size: 1 }, port2)
    const response = await streams.respond(request('/__dl/t/b'))
    const reader = response!.body!.getReader()
    const read = reader.read()
    vi.advanceTimersByTime(10 * 60_000)
    streams.handle({ type: 'ping' })
    vi.advanceTimersByTime(10 * 60_000)
    streams.handle({ type: 'ping' })
    vi.advanceTimersByTime(11 * 60_000 - 1)
    let settled = false
    void read.then(() => (settled = true), () => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    vi.advanceTimersByTime(1)
    await expect(read).rejects.toThrow('The download stopped.')
  })
})

describe('file names', () => {
  test.for([
    ['report.pdf', 'attachment; filename="report.pdf"; filename*=UTF-8\'\'report.pdf'],
    ['a "quoted" \\ name.txt', 'attachment; filename="a _quoted_ _ name.txt"; filename*=UTF-8\'\'a%20%22quoted%22%20%5C%20name.txt'],
    ['日本語.txt', 'attachment; filename="___.txt"; filename*=UTF-8\'\'%E6%97%A5%E6%9C%AC%E8%AA%9E.txt'],
    ['', 'attachment; filename="download"; filename*=UTF-8\'\'download'],
    ['bad\ud800.txt', 'attachment; filename="bad_.txt"; filename*=UTF-8\'\'bad%EF%BF%BD.txt'],
  ] as const)('%j', ([name, header]) => {
    expect(disposition(name)).toBe(header)
  })

  test('a long name is cut to 200 UTF-8 bytes and keeps its extension', () => {
    const fitted = fitName(`${'é'.repeat(150)}.pdf`)
    expect(new TextEncoder().encode(fitted).length).toBeLessThanOrEqual(200)
    expect(fitted).toBe(`${'é'.repeat(98)}.pdf`)
    expect(fitName('a'.repeat(200))).toBe('a'.repeat(200))
    expect(fitName(`${'a'.repeat(250)}.averyveryverylongext`)).toBe('a'.repeat(200))
  })
})
