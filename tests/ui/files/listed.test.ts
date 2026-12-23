// Rows that Drive only lists stand beside its own, so each action has to tell what it can do to a selection of both.
import type { CrawlState } from '../../../src/domain/crawl'
import type { BackendEntry, LibraryView, Node } from '../../../src/domain/types'
import type { Row } from '../../../src/ui/files/listing'

import { describe, expect, test } from 'vite-plus/test'

import { crawledFolderId, emptyCrawlState } from '../../../src/domain/crawl'
import { canMove, deletionOf, foldersBeside, listedOf, ownIds, parentOfRow, placeOf } from '../../../src/ui/files/listed'
import { unifiedFolderRows } from '../../../src/ui/files/unified'
import { file, folder, viewOf } from '../view'

const NAS: BackendEntry = { id: 'nas', kind: 'webdav', name: 'Nas', url: 'https://dav.example.com/', auth: null, encrypted: true, mirror: false }
const SITE: BackendEntry = { id: 'site', kind: 'site', name: 'Site', provider: 'memory', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false }

const nodes: Node[] = [folder('docs', 'Docs'), folder('old', 'Old', 'docs'), file('mine', 'mine.txt')]
const view: LibraryView = { ...viewOf(nodes), backends: new Map([NAS, SITE].map(entry => [entry.id, entry])) }

const crawlOf = (files: Record<string, string[]>): CrawlState => ({
  ...emptyCrawlState(),
  byBackend: new Map(Object.entries(files).map(([backendId, paths]) =>
    [backendId, { backendId, crawledAt: 1, entries: paths.map(path => ({ path, size: 1, modified: 1 })) }])),
})

const crawl = crawlOf({
  nas: ['a.txt', 'Docs/b.txt', 'both/c.txt', 'both/deep/d.txt', 'only/e.txt'],
  site: ['f.txt', 'both/g.txt', 'far/h.txt'],
})

const rowsAt = (folderId: string | null, path: string | null = null) => unifiedFolderRows(view, crawl, folderId, path, { key: 'name', dir: 'asc' }, null)
const all = [...rowsAt(null), ...rowsAt('docs'), ...rowsAt(null, 'both')]
const row = (name: string): Row => {
  const found = all.find(({ node }) => node.name === name)
  if (!found) throw new Error(`no row ${name}`)
  return found
}
const rows = (...names: string[]) => names.map(row)

test('a row stands for a file, and a folder for one on each storage that has it', () => {
  expect(listedOf(rows('a.txt', 'both', 'mine.txt', 'Docs'))).toEqual([
    { backendId: 'nas', path: 'a.txt', folder: false },
    { backendId: 'nas', path: 'both', folder: true },
    { backendId: 'site', path: 'both', folder: true },
  ])
  expect(ownIds(rows('a.txt', 'both', 'mine.txt', 'Docs'))).toEqual(['mine', 'docs'])
})

test.for<[string, string | null, { path: string, id?: string | null }]>([
  ['mine.txt', null, { path: '', id: null }],
  ['a.txt', null, { path: '', id: null }],
  ['Old', 'docs', { path: 'Docs', id: 'docs' }],
  ['b.txt', 'docs', { path: 'Docs', id: 'docs' }],
  ['deep', crawledFolderId('both'), { path: 'both' }],
])('%s lies in the folder that the list shows', ([name, parent, place]) => {
  expect(parentOfRow(view, row(name))).toBe(parent)
  expect(placeOf(view, parent)).toEqual(place)
})

describe('canMove', () => {
  test.for<[string, string[], string | null, boolean]>([
    ['a found file into a folder of Drive', ['f.txt'], 'old', true],
    ['a found file into a folder of its storage', ['a.txt'], crawledFolderId('only'), true],
    ['not into one that its storage has not', ['f.txt'], crawledFolderId('only'), false],
    ['not when only one of two storages has it', ['both'], crawledFolderId('only'), false],
    ['not a file of Drive into a folder of a storage', ['mine.txt', 'a.txt'], crawledFolderId('only'), false],
    ['not where it is', ['a.txt', 'mine.txt'], null, false],
    ['one of them from elsewhere', ['a.txt', 'b.txt'], null, true],
    ['not a folder into itself', ['only'], crawledFolderId('only'), false],
    ['nor into one inside it', ['both'], crawledFolderId('both/deep'), false],
  ])('%s', ([, names, target, isFree]) => {
    expect(canMove(view, crawl, rows(...names), target)).toBe(isFree)
  })

  test('the folders of a storage are offered when all of the files are on it', () => {
    expect([...foldersBeside(view, crawl, rows('a.txt', 'b.txt'))].sort()).toEqual(['Docs', 'both', 'both/deep', 'only'])
    for (const names of [['a.txt', 'f.txt'], ['a.txt', 'mine.txt'], ['both'], []]) expect(foldersBeside(view, crawl, rows(...names)).size).toBe(0)
  })
})

test.for<[string[], string, number]>([
  [['mine.txt', 'Docs'], 'Move to trash', 0],
  [['f.txt', 'mine.txt'], 'Move to trash', 0],
  [['a.txt'], 'Delete forever', 1],
  [['a.txt', 'only'], 'Delete forever', 2],
  [['a.txt', 'mine.txt'], 'Delete', 1],
  [['a.txt', 'f.txt'], 'Delete', 1],
  [['both'], 'Delete', 2],
])('to delete %s is to %s, and %i go for good', ([names, label, lost]) => {
  expect(deletionOf(view, crawl, rows(...names))).toMatchObject({ label, lost })
})

test('of a folder the files that are listed in it go, and none that come there later', () => {
  expect(deletionOf(view, crawl, rows('both', 'mine.txt', 'a.txt')).files).toEqual([
    { backendId: 'nas', path: 'both/c.txt', folder: false },
    { backendId: 'nas', path: 'both/deep/d.txt', folder: false },
    { backendId: 'site', path: 'both/g.txt', folder: false },
    { backendId: 'nas', path: 'a.txt', folder: false },
  ])
})
