// A storage that takes a request and never answers must not hold up everything that waits for it.
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createS3Store } from '../../src/backends/raw/s3'
import { createWebDavStore } from '../../src/backends/raw/webdav'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const stores = {
  S3: () => createS3Store({
    kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.test', region: 'r', bucket: 'b',
    accessKeyId: 'a', secretAccessKey: 's', prefix: '', pathStyle: true, encrypted: false,
  }),
  WebDAV: () => createWebDavStore({ kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/files/', auth: null }),
}

test('a WebDAV redirect keeps the byte range and leaves the sign-in with the first server', async () => {
  vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' })
  const store = createWebDavStore({ kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/files/', auth: { token: 'local-test' } })
  const destination = 'https://files.example.test/movie'
  const seen: Request[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    seen.push(request)
    if (request.url === destination) return new Response('abcd', { status: 206 })
    return Object.defineProperties(new Response('whole', { headers: { 'content-length': String(512 * 1_048_576) } }), {
      redirected: { value: true },
      url: { value: destination },
    })
  })
  expect(await new Response(store.read('movie', 1024, 1028)).text()).toBe('abcd')
  expect(seen.map(request => [request.url, request.headers.get('range'), request.headers.get('authorization')])).toEqual([
    ['https://dav.example.test/files/movie', 'bytes=1024-1027', 'Bearer local-test'],
    [destination, 'bytes=1024-1027', null],
  ])
})

describe('a host that never answers', () => {
  test.for(['S3', 'WebDAV'] as const)('%s: looking for a file and removing one are given up', async kind => {
    const limits: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      limits.push(ms)
      return AbortSignal.abort(new DOMException('No answer.', 'TimeoutError'))
    })
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason as Error)
    }))
    const store = stores[kind]()
    await expect(store.size('a.txt')).rejects.toMatchObject({ name: 'TimeoutError' })
    await expect(store.remove('a.txt')).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(limits).toEqual([60_000, 60_000])
  })
})
