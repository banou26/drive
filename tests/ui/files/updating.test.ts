import type { BackendEntry, Id, LibraryView } from '../../../src/domain/types'
import type { Row } from '../../../src/ui/files/listing'

import { describe, expect, test } from 'vite-plus/test'

import { crawledFileId } from '../../../src/domain/crawl'
import { FKN_BACKEND } from '../../../src/domain/types'
import { updatingFiles, updatingForRow } from '../../../src/ui/files/updating'
import { file, viewOf } from '../view'

const davEntry = (id: Id, name: string): BackendEntry =>
  ({ id, kind: 'webdav', name, url: 'https://dav.example.com/', auth: null, encrypted: true, mirror: false })

const withBackends = (base: LibraryView, entries: BackendEntry[]): LibraryView =>
  ({ ...base, backends: new Map(entries.map(entry => [entry.id, entry])) })

describe('updatingFiles', () => {
  test('combines explicit provider toggles, crawled adopts, and reconciler work while deduplicating pairs and skipping trashed files', () => {
    const base = viewOf([
      file('f1', 'alpha.txt', null),
      file('f2', 'beta.txt', null),
      file('f3', 'trashed.txt', null, { trashedAt: 100 }),
    ])
    const view = withBackends(base, [davEntry('b1', 'NAS')])

    const items = updatingFiles(
      view,
      [
        { rowId: 'f1', contentId: 'c-f1', name: 'alpha.txt', backendId: 'b1', enabled: true },
        { rowId: crawledFileId('b1', 'ext.txt'), contentId: null, name: 'ext.txt', backendId: FKN_BACKEND, enabled: true },
      ],
      new Map([
        ['c-f1', 'b1'],
        ['c-f2', FKN_BACKEND],
        ['c-f3', 'b1'],
      ]),
    )

    expect(items).toEqual([
      {
        key: 'f1\0b1',
        rowId: 'f1',
        contentId: 'c-f1',
        name: 'alpha.txt',
        backendId: 'b1',
        providerName: 'NAS',
        providerTag: 'webdav',
      },
      {
        key: `${crawledFileId('b1', 'ext.txt')}\0${FKN_BACKEND}`,
        rowId: crawledFileId('b1', 'ext.txt'),
        contentId: null,
        name: 'ext.txt',
        backendId: FKN_BACKEND,
        providerName: 'FKN Storage',
        providerTag: 'fkn',
      },
      {
        key: 'f2\0fkn',
        rowId: 'f2',
        contentId: 'c-f2',
        name: 'beta.txt',
        backendId: FKN_BACKEND,
        providerName: 'FKN Storage',
        providerTag: 'fkn',
      },
    ])
  })
})

describe('updatingForRow', () => {
  test('matches Drive files by rowId or contentId and crawled rows by rowId', () => {
    const items = [
      {
        key: 'f1\0b1',
        rowId: 'f1',
        contentId: 'c-shared',
        name: 'one.txt',
        backendId: 'b1',
        providerName: 'NAS',
        providerTag: 'dav',
      },
      {
        key: `${crawledFileId('b1', 'ext.txt')}\0${FKN_BACKEND}`,
        rowId: crawledFileId('b1', 'ext.txt'),
        contentId: null,
        name: 'ext.txt',
        backendId: FKN_BACKEND,
        providerName: 'FKN Storage',
        providerTag: 'fkn',
      },
    ]

    const sameContentRow: Row = {
      node: { ...file('f2', 'copy.txt'), contentId: 'c-shared' },
      date: 0,
      size: 10,
    }
    const crawledRow: Row = {
      node: file(crawledFileId('b1', 'ext.txt'), 'ext.txt'),
      date: 0,
      size: 10,
      crawled: { backendId: 'b1', path: 'ext.txt', folder: false },
    }
    const unrelatedRow: Row = {
      node: file('f9', 'other.txt'),
      date: 0,
      size: 10,
    }

    expect(updatingForRow(sameContentRow, items)?.backendId).toBe('b1')
    expect(updatingForRow(crawledRow, items)?.backendId).toBe(FKN_BACKEND)
    expect(updatingForRow(unrelatedRow, items)).toBeUndefined()
  })
})
