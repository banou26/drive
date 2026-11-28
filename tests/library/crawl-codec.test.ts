import { describe, expect, test } from 'vite-plus/test'

import { gzipValue } from '../../src/library/codec'
import { decodeCrawl, encodeCrawl } from '../../src/library/crawl-codec'

const gzipJson = (value: unknown) => gzipValue(value)

describe('crawl codec', () => {
  test('round-trips a valid provider crawl as gzip', async () => {
    const crawl = {
      backendId: 'gd1',
      crawledAt: 1_700_000_000_000,
      entries: [
        { path: 'Taxes/2025.pdf', size: 1234, modified: 1_700_000_000_000 },
        { path: 'notes.txt', size: 0, modified: 0 },
      ],
    }
    const bytes = await encodeCrawl(crawl)
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b])
    expect(await decodeCrawl(bytes)).toEqual(crawl)
  })

  test('rejects unsupported versions and corrupt payloads', async () => {
    expect(await decodeCrawl(await gzipJson({ v: 2, backendId: 'gd1', crawledAt: 1, entries: [] }))).toBe('unsupported')
    expect(await decodeCrawl(new Uint8Array([0x1f, 0x8b, 0, 0]))).toBe('corrupt')
    expect(await decodeCrawl(await gzipJson({ v: 1, backendId: 'bad/id', crawledAt: 1, entries: [] }))).toBe('corrupt')
    expect(await decodeCrawl(await gzipJson({ v: 1, backendId: 'gd1', crawledAt: 1, entries: [{ path: '../secret', size: 1, modified: 1 }] }))).toBe('corrupt')
    expect(await decodeCrawl(await gzipJson({ v: 1, backendId: 'gd1', crawledAt: 1, entries: [{ path: '/root.txt', size: 1, modified: 1 }] }))).toBe('corrupt')
    expect(await decodeCrawl(await gzipJson({ v: 1, backendId: 'gd1', crawledAt: 1, entries: [{ path: 'a.txt', size: -1, modified: 1 }] }))).toBe('corrupt')
    expect(await decodeCrawl(await gzipJson({ v: 1, backendId: 'gd1', crawledAt: 1, entries: [], extra: true }))).toBe('corrupt')
  })
})
