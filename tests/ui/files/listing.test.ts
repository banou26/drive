// The list's order and its flat views are derived here only, so a wrong sort or a trashed node leaking into Starred,
// Recent or a search would show on every screen at once.
import type { Content, FileNode, FolderNode, LibraryView, Node } from '../../../src/domain/types'
import type { Sort } from '../../../src/ui/files/listing'

import { describe, expect, test } from 'vite-plus/test'

import { emptyView } from '../../../src/domain/view'
import {
  folderRows, locationOf, RECENT_LIMIT, recentRows, searchRows, starredRows, trashRows, usageOf,
} from '../../../src/ui/files/listing'

const folder = (id: string, name: string, parentId: string | null = null, extra: Partial<FolderNode> = {}): FolderNode =>
  ({ id, parentId, name, createdAt: 0, starred: false, trashedAt: null, sharedAt: null, ...extra })

const file = (id: string, name: string, parentId: string | null, modifiedAt: number, extra: Partial<FileNode> = {}): FileNode =>
  ({ ...folder(id, name, parentId), contentId: `c-${id}`, modifiedAt, ...extra })

const viewOf = (nodes: Node[], sizes: Record<string, number> = {}): LibraryView => {
  const contents = new Map<string, Content>()
  for (const node of nodes) {
    if (!('contentId' in node) || contents.has(node.contentId)) continue
    contents.set(node.contentId, { id: node.contentId, size: sizes[node.id] ?? 0, mime: 'text/plain', key: 'k', replicas: [] })
  }
  return { ...emptyView(), rev: 1, nodes: new Map(nodes.map(node => [node.id, node])), contents }
}

const names = (rows: readonly { node: Node }[]) => rows.map(row => row.node.name)

const byName: Sort = { key: 'name', dir: 'asc' }

describe('folderRows', () => {
  const view = viewOf([
    file('f1', 'b.txt', null, 30),
    folder('d1', 'Zed'),
    file('f2', 'a.txt', null, 10),
    folder('d2', 'apple'),
    file('f3', 'file10', null, 20),
    file('f4', 'file9', null, 20),
    file('f5', 'gone.txt', null, 5, { trashedAt: 1 }),
    file('f6', 'inner.txt', 'd1', 1),
  ], { f1: 300, f2: 100, f3: 200, f4: 200 })

  test('folders come first, then names in natural order, ignoring case', () => {
    expect(names(folderRows(view, null, byName))).toEqual(['apple', 'Zed', 'a.txt', 'b.txt', 'file9', 'file10'])
  })

  test('descending flips the key but keeps folders first', () => {
    expect(names(folderRows(view, null, { key: 'name', dir: 'desc' }))).toEqual(['Zed', 'apple', 'file10', 'file9', 'b.txt', 'a.txt'])
  })

  test('equal keys fall back to the name, ascending in either direction', () => {
    expect(names(folderRows(view, null, { key: 'size', dir: 'desc' }))).toEqual(['apple', 'Zed', 'b.txt', 'file9', 'file10', 'a.txt'])
    expect(names(folderRows(view, null, { key: 'date', dir: 'asc' }))).toEqual(['apple', 'Zed', 'a.txt', 'file9', 'file10', 'b.txt'])
  })

  test('equal names fall back to the id', () => {
    const twins = viewOf([file('b', 'same', null, 0), file('a', 'same', null, 0)])
    expect(folderRows(twins, null, byName).map(row => row.node.id)).toEqual(['a', 'b'])
  })

  test('lists the children of one folder, without the trashed ones', () => {
    expect(names(folderRows(view, 'd1', byName))).toEqual(['inner.txt'])
  })

  test('answers the same array for the same view and sort', () => {
    expect(folderRows(view, null, byName)).toBe(folderRows(view, null, byName))
  })

  test('a folder has no size, a file the size of its content', () => {
    const rows = folderRows(view, null, byName)
    expect(rows.map(row => row.size)).toEqual([null, null, 100, 300, 200, 200])
  })
})

describe('the flat lists', () => {
  const view = viewOf([
    folder('d1', 'Work', null, { starred: true }),
    folder('d2', 'Old', null, { trashedAt: 5 }),
    file('f1', 'report.pdf', 'd1', 10, { starred: true }),
    file('f2', 'Report draft.txt', null, 30),
    file('f3', 'buried.txt', 'd2', 50, { starred: true }),
    file('f4', 'binned.txt', null, 60, { trashedAt: 9 }),
  ])

  test('Starred holds every starred node outside the trash, wherever it is', () => {
    expect(names(starredRows(view, byName))).toEqual(['Work', 'report.pdf'])
  })

  test('Recent holds files outside the trash, newest first by default', () => {
    expect(names(recentRows(view, { key: 'date', dir: 'desc' }))).toEqual(['Report draft.txt', 'report.pdf'])
  })

  test('Recent keeps only the newest files', () => {
    const many = viewOf(Array.from({ length: RECENT_LIMIT + 20 }, (_, index) => file(`f${index}`, `n${index}`, null, index)))
    const rows = recentRows(many, byName)
    expect(rows).toHaveLength(RECENT_LIMIT)
    expect(Math.min(...rows.map(row => row.date))).toBe(20)
  })

  test('a search matches part of a name in any case, outside the trash only', () => {
    expect(names(searchRows(view, 'REPORT', byName))).toEqual(['Report draft.txt', 'report.pdf'])
    expect(names(searchRows(view, '  draft ', byName))).toEqual(['Report draft.txt'])
    expect(names(searchRows(view, 'buried', byName))).toEqual([])
  })

  test('the location is the folder path from Files', () => {
    expect(locationOf(view, 'f1')).toBe('Files / Work')
    expect(locationOf(view, 'f2')).toBe('Files')
  })

  test('the trash lists what was trashed itself, dated by when', () => {
    const rows = trashRows(view, { key: 'date', dir: 'desc' })
    expect(rows.map(row => [row.node.name, row.date])).toEqual([['Old', 5], ['binned.txt', 9]])
  })

  test('usage counts live files and their contents once, and what only the trash holds', () => {
    const shared = viewOf([
      file('a', 'a', null, 0),
      file('b', 'b', null, 0, { contentId: 'c-a' }),
      file('c', 'c', null, 0, { trashedAt: 1 }),
      file('d', 'd', null, 0, { trashedAt: 1, contentId: 'c-a' }),
    ], { a: 100, c: 7 })
    expect(usageOf(shared)).toEqual({ files: 2, size: 100, trash: 7 })
  })
})
