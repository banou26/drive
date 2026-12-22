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
