import type { BackendEntry, Content, LibraryView } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import {
  crawledFileId, crawledFolderId, crawlPath, filterCrawledEntries, normalizeCrawlPath,
  parseCrawledFileId, parseCrawledFolderId, parseCrawlPath,
} from '../../src/domain/crawl'
import { allProviders, contentProviders, providerInfoOf, providerTagOf } from '../../src/domain/providers'
import { FKN_BACKEND } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

describe('crawl path and id helpers', () => {
  test('normalizeCrawlPath accepts safe relative paths and rejects traversal or control chars', () => {
    expect(normalizeCrawlPath('Taxes/2025.pdf')).toBe('Taxes/2025.pdf')
    expect(normalizeCrawlPath('a')).toBe('a')
    expect(normalizeCrawlPath('')).toBe(null)
    expect(normalizeCrawlPath('/leading.txt')).toBe(null)
    expect(normalizeCrawlPath('trailing/')).toBe(null)
    expect(normalizeCrawlPath('a//b.txt')).toBe(null)
    expect(normalizeCrawlPath('a/./b.txt')).toBe(null)
    expect(normalizeCrawlPath('a/../b.txt')).toBe(null)
    expect(normalizeCrawlPath('bad\nline.txt')).toBe(null)
    expect(normalizeCrawlPath('x'.repeat(2049))).toBe(null)
  })

  test('crawlPath, crawledFileId, and crawledFolderId round-trip and reject malformed inputs', () => {
    expect(parseCrawlPath(crawlPath('b_1-2'))).toBe('b_1-2')
    expect(parseCrawlPath('v2/log/writer/00000001')).toBe(null)
    expect(parseCrawlPath('v2/crawl/bad/id')).toBe(null)

    const fileId = crawledFileId('gd1', 'Docs/notes.txt')
    expect(parseCrawledFileId(fileId)).toEqual({ backendId: 'gd1', path: 'Docs/notes.txt' })
    expect(parseCrawledFileId('plain-id')).toBe(null)
    expect(parseCrawledFileId('crawl::a')).toBe(null)
    expect(parseCrawledFileId('crawl:gd1:../secret')).toBe(null)

    const dirId = crawledFolderId('Docs/2025')
    expect(parseCrawledFolderId(dirId)).toBe('Docs/2025')
    expect(parseCrawledFolderId('crawl-dir:../bad')).toBe(null)
    expect(parseCrawledFolderId('other')).toBe(null)
  })
})

describe('filterCrawledEntries', () => {
  test('strips Drive internals and managed replicas while keeping third-party files', () => {
    const view: LibraryView = {
      ...emptyView(),
      contents: new Map<string, Content>([['c1', {
        id: 'c1',
        size: 5,
        mime: 'text/plain',
        key: KEY,
        replicas: [
          { backendId: 'gd1', locator: 'plain.txt', encrypted: false, storedSize: 5 },
          { backendId: 'gd1', locator: '/Adopted/moved.txt', encrypted: false, storedSize: 5 },
        ],
      }]]),
    }
    const siteEntry = {
      id: 'gd1',
      kind: 'site' as const,
      name: 'Google Drive',
      provider: 'google-drive',
      jar: 'persistent' as const,
      folder: 'FKN Drive',
      encrypted: true,
      mirror: false,
    }
    const filtered = filterCrawledEntries(siteEntry, view, [
      { path: 'FKN Drive/objects/abc123', size: 100, modified: 1 },
      { path: 'FKN Drive/.drive/state', size: 10, modified: 2 },
      { path: 'FKN Drive/.drive-probe-1', size: 1, modified: 3 },
      { path: 'FKN Drive/Sub/.drive-copy-temp', size: 2, modified: 4 },
      { path: 'FKN Drive/plain.txt', size: 5, modified: 5 },
      { path: 'Adopted/moved.txt', size: 5, modified: 6 },
      { path: '../escape.txt', size: 5, modified: 7 },
      { path: 'Taxes/2025.pdf', size: 20, modified: 8 },
      { path: 'Taxes/2025.pdf', size: 20, modified: 8 },
    ])
    expect(filtered).toEqual([{ path: 'Taxes/2025.pdf', size: 20, modified: 8 }])
  })

  test('does not drop a folder named objects on unencrypted S3 unless tracked', () => {
    const view = emptyView()
    const entry = {
      id: 's3-1',
      kind: 's3' as const,
      name: 'Bucket',
      endpoint: 'https://s3.example.test',
      region: 'us-east-1',
      bucket: 'b',
      accessKeyId: 'a',
      secretAccessKey: 's',
      prefix: '',
      pathStyle: true,
      encrypted: false,
      mirror: false,
    }
    const filtered = filterCrawledEntries(entry, view, [
      { path: 'objects/design.svg', size: 12, modified: 9 },
      { path: '.drive/meta', size: 1, modified: 10 },
    ])
    expect(filtered).toEqual([{ path: 'objects/design.svg', size: 12, modified: 9 }])
  })
})

describe('providers domain metadata', () => {
  test('maps short tags and orders FKN first then added storages by name', () => {
    const backends = new Map<string, BackendEntry>([
      ['od', { id: 'od', kind: 'site', name: 'Work OneDrive', provider: 'onedrive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false }],
      ['gd', { id: 'gd', kind: 'site', name: 'Personal Google', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false }],
      ['b', {
        id: 'b', kind: 's3', name: 'Archive Bucket', endpoint: 'https://s3.example.test', region: 'r', bucket: 'b',
        accessKeyId: 'a', secretAccessKey: 's', prefix: '', pathStyle: true, encrypted: true, mirror: false,
      }],
    ])
    const view: LibraryView = { ...emptyView(), backends }

    const od = view.backends.get('od')
    const gd = view.backends.get('gd')
    const s3 = view.backends.get('b')
    expect(providerTagOf(null)).toBe('fkn')
    expect(gd ? providerTagOf(gd) : null).toBe('gdrive')
    expect(od ? providerTagOf(od) : null).toBe('onedrive')
    expect(s3 ? providerTagOf(s3) : null).toBe('s3')
    expect(providerInfoOf(view, FKN_BACKEND)).toEqual({ id: 'fkn', tag: 'fkn', name: 'FKN Storage' })
    expect(providerInfoOf(view, 'missing')).toBe(null)
    expect(allProviders(view).map(p => p.tag)).toEqual(['fkn', 's3', 'gdrive', 'onedrive'])

    const content = {
      id: 'c1',
      size: 1,
      mime: 'text/plain',
      key: KEY,
      replicas: [
        { backendId: 'od', locator: 'objects/1', encrypted: true, storedSize: 1 },
        { backendId: 'fkn', locator: 'https://cdn.fkn.app/x', encrypted: true, storedSize: 1 },
        { backendId: 'deleted-backend', locator: 'objects/2', encrypted: true, storedSize: 1 },
      ],
    }
    expect(contentProviders(view, content).map(p => p.tag)).toEqual(['fkn', 'onedrive'])
  })
})
