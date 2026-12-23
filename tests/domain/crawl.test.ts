import type { BackendEntry, Content, LibraryView } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import {
  crawledFileId, crawledFolderId, crawlPath, emptyCrawlState, filterCrawledEntries, holdsDrives, listedFiles, normalizeCrawlPath,
  parseCrawledFileId, parseCrawledFolderId, parseCrawlPath,
} from '../../src/domain/crawl'
import { allProviders, contentProviders, providerInfoOf, providerTagOf } from '../../src/domain/providers'
import { FKN_BACKEND } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

const site = (id: string, folder: string, provider = 'google-drive'): BackendEntry =>
  ({ id, kind: 'site', name: id, provider, jar: 'persistent', folder, encrypted: false, mirror: false })
const dav = (id: string, url: string): BackendEntry => ({ id, kind: 'webdav', name: id, url, auth: null, encrypted: false, mirror: false })
const bucket = (id: string, prefix: string, name = 'b'): BackendEntry => ({
  id, kind: 's3', name: id, endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: name, accessKeyId: 'a', secretAccessKey: 's', prefix, pathStyle: true, encrypted: false, mirror: false,
})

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
      { path: `FKN Drive/objects/gd1-${'0a'.repeat(16)}`, size: 100, modified: 1 },
      { path: `FKN Drive/objects/${'1b'.repeat(16)}`, size: 100, modified: 1 },
      { path: `Other/objects/0f8fad5b-d9cb-469f-a165-70867728950e-${'2c'.repeat(16)}`, size: 100, modified: 1 },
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

  test('a folder of a person that is named objects is kept', () => {
    const sealed = '0a'.repeat(16)
    const paths = ['objects/design.svg', 'objects/2026-12-24', `objects/${sealed}.png`, `my-objects/${sealed}`, 'Drive/a.txt', '.drives/b.txt']
    const filtered = filterCrawledEntries(bucket('s3-1', ''), emptyView(), [...paths, `objects/${sealed}`, '.drive/meta'].map(path => ({ path, size: 1, modified: 9 })))
    expect(filtered.map(({ path }) => path)).toEqual(paths)
  })
})

describe('storages in the same place', () => {
  const places: [string, BackendEntry, BackendEntry, BackendEntry, string][] = [
    ['service', site('outer', 'FKN Drive'), site('inner', 'Apps/My Drive'), site('far', 'Apps/My Drive', 'onedrive'), 'Apps/My Drive'],
    ['WebDAV server', dav('outer', 'https://dav.example.com/files/'), dav('inner', 'https://dav.example.com/files/My%20Drive/'), dav('far', 'https://dav.example.org/files/My%20Drive/'), 'My Drive'],
    ['bucket', bucket('outer', 'mine'), bucket('inner', 'mine/My Drive'), bucket('far', 'mine/My Drive', 'other'), 'My Drive'],
  ]
  const withCopy = (backends: readonly BackendEntry[], backendId: string, locator: string): LibraryView => ({
    ...emptyView(),
    backends: new Map(backends.map(entry => [entry.id, entry])),
    contents: new Map([['c', { id: 'c', size: 1, mime: 'text/plain', key: KEY, replicas: [{ backendId, locator, encrypted: false, storedSize: 1 }] }]]),
  })
  const listed = (entry: BackendEntry, view: LibraryView, paths: readonly string[]) =>
    filterCrawledEntries(entry, view, paths.map(path => ({ path, size: 1, modified: 1 }))).map(({ path }) => path)

  test.for(places)('a copy that one has is not listed as a file of the other on the same %s', ([, outer, inner, far, folder]) => {
    const files = [`${folder}/a.txt`, `${folder}/b.txt`, 'a.txt']
    expect(listed(outer, withCopy([outer, inner], 'inner', 'a.txt'), files)).toEqual([`${folder}/b.txt`, 'a.txt'])
    expect(listed(outer, withCopy([outer, far], 'far', 'a.txt'), files)).toEqual(files)
    if (outer.kind === 'site') return
    expect(listed(inner, withCopy([outer, inner], 'outer', `${folder}/a.txt`), ['a.txt', 'b.txt'])).toEqual(['b.txt'])
    for (const elsewhere of ['a.txt', 'My Cabin/a.txt']) {
      expect(listed(inner, withCopy([outer, inner], 'outer', elsewhere), ['a.txt', 'b.txt'])).toEqual(['a.txt', 'b.txt'])
    }
  })

  test('nor is one of a storage beside it, whatever the names', () => {
    const [one, two] = [dav('one', 'https://dav.example.com/a/'), dav('two', 'https://dav.example.com/bbtrip/')]
    expect(holdsDrives(one, withCopy([one, two], 'two', 'a.txt'), 'trip')).toBe(false)
  })

  test('a copy that the storage lists in another case is not listed, but a file of that name is when it is another one', () => {
    const nas = dav('nas', 'https://dav.example.com/files/')
    const view = withCopy([nas], 'nas', 'Docs/Notes.txt')
    const shown = (...files: [string, number][]) => filterCrawledEntries(nas, view, files.map(([path, size]) => ({ path, size, modified: 1 }))).map(({ path }) => path)
    expect(shown(['docs/notes.txt', 1])).toEqual([])
    expect(shown(['docs/notes.txt', 2])).toEqual(['docs/notes.txt'])
    expect(shown(['Docs/Notes.txt', 1], ['docs/notes.txt', 1])).toEqual(['docs/notes.txt'])
    expect(['DOCS', 'docs/notes.txt', 'docs/note', 'doc'].map(path => holdsDrives(nas, view, path))).toEqual([true, true, false, false])
  })

  test('two folders on a device are not, since nothing tells where they lie', () => {
    const [one, two] = ['one', 'two'].map((id): BackendEntry => ({ id, kind: 'local', name: id, encrypted: false, mirror: false }))
    expect(listed(one!, withCopy([one!, two!], 'two', 'a.txt'), ['a.txt'])).toEqual(['a.txt'])
    expect(listed(two!, withCopy([one!, two!], 'two', 'a.txt'), ['a.txt'])).toEqual([])
  })

  test.for(places)('the folder of the other is one that holds files of Drive, on a %s', ([, outer, inner, far, folder]) => {
    const [parent = ''] = folder.split('/')
    for (const each of [folder, parent]) expect(holdsDrives(outer, withCopy([outer, inner], 'gone', 'a.txt'), each)).toBe(true)
    for (const each of ['My', `${folder}/Photos`, 'a.txt']) expect(holdsDrives(outer, withCopy([outer, inner], 'inner', 'a.txt'), each)).toBe(false)
    expect(holdsDrives(outer, withCopy([outer, far], 'far', 'a.txt'), folder)).toBe(false)
    expect(holdsDrives(outer, withCopy([outer, inner], 'inner', 'Photos/a.txt'), `${folder}/Photos`)).toBe(true)
  })
})

// Each row, menu and drag asks for it, and a storage can hold a hundred thousand files.
test('what is listed is worked out once for a library and a crawl', () => {
  const entries = [{ path: 'a.txt', size: 5, modified: 1 }, { path: 'b.txt', size: 5, modified: 1 }]
  const nas = dav('nas', 'https://dav.example.com/')
  const copy = { id: 'c', size: 5, mime: 'text/plain', key: KEY, replicas: [{ backendId: 'nas', locator: 'b.txt', encrypted: false, storedSize: 5 }] }
  const view: LibraryView = { ...emptyView(), backends: new Map([['nas', nas]]), contents: new Map([['c', copy]]) }
  const crawl = { ...emptyCrawlState(), byBackend: new Map(['nas', 'removed'].map(backendId => [backendId, { backendId, crawledAt: 1, entries }])) }
  expect([...listedFiles(view, crawl)]).toEqual([['nas', [entries[0]]]])
  expect(listedFiles(view, crawl)).toBe(listedFiles(view, crawl))
  expect(listedFiles(view, { ...crawl })).not.toBe(listedFiles(view, crawl))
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
