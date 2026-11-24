import { describe, expect, test } from 'vite-plus/test'

import {
  canMove,
  collectSubtree,
  countStoredObjects,
  deduplicateZipPaths,
  formatBytes,
  getBreadcrumbs,
  guessMimeFromName,
  isEffectivelyTrashed,
  listVisibleEntries,
  resolveRestoreParent,
} from '../../src/drive/tree'
import type { DriveIndex } from '../../src/drive/types'

const sampleIndex = (): DriveIndex => ({
  v: 1,
  entries: {
    work: {
      id: 'work',
      kind: 'folder',
      parentId: null,
      name: 'Work',
      starred: true,
      createdAt: 100,
      updatedAt: 200,
    },
    sub: {
      id: 'sub',
      kind: 'folder',
      parentId: 'work',
      name: 'Specs',
      createdAt: 110,
      updatedAt: 210,
    },
    doc: {
      id: 'doc',
      kind: 'file',
      parentId: 'sub',
      name: 'spec-10.md',
      mime: 'text/markdown',
      size: 1200,
      url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001',
      key: 'A'.repeat(43),
      starred: true,
      createdAt: 120,
      updatedAt: 500,
    },
    doc2: {
      id: 'doc2',
      kind: 'file',
      parentId: 'sub',
      name: 'spec-2.md',
      mime: 'text/markdown',
      size: 300,
      url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000002',
      key: 'B'.repeat(43),
      createdAt: 130,
      updatedAt: 400,
    },
    trashedDir: {
      id: 'trashedDir',
      kind: 'folder',
      parentId: null,
      name: 'Old',
      trashedAt: 900,
      createdAt: 50,
      updatedAt: 900,
    },
    trashedChild: {
      id: 'trashedChild',
      kind: 'file',
      parentId: 'trashedDir',
      name: 'hidden.txt',
      mime: 'text/plain',
      size: 10,
      url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000003',
      key: 'C'.repeat(43),
      starred: true,
      createdAt: 60,
      updatedAt: 60,
    },
  },
  tombstones: {},
})

describe('tree helpers', () => {
  test('inherits trashed status from ancestors and stops on cycles', () => {
    const idx = sampleIndex()
    expect(isEffectivelyTrashed(idx.entries, idx.entries.trashedChild!)).toBe(true)
    expect(isEffectivelyTrashed(idx.entries, idx.entries.doc!)).toBe(false)

    idx.entries.work!.parentId = 'sub'
    expect(isEffectivelyTrashed(idx.entries, idx.entries.doc!)).toBe(false)
    expect(getBreadcrumbs(idx.entries, 'sub').length).toBeLessThanOrEqual(2)
  })

  test('builds breadcrumbs and rejects self/descendant or trashed move targets', () => {
    const idx = sampleIndex()
    expect(getBreadcrumbs(idx.entries, 'sub').map((f) => f.name)).toEqual(['Work', 'Specs'])
    expect(canMove(idx.entries, ['work'], 'sub')).toBe(false)
    expect(canMove(idx.entries, ['work'], 'work')).toBe(false)
    expect(canMove(idx.entries, ['doc'], 'trashedDir')).toBe(false)
    expect(canMove(idx.entries, ['doc'], null)).toBe(true)
    expect(canMove(idx.entries, ['sub'], null)).toBe(true)
  })

  test('collects subtree once even with cyclic links', () => {
    const idx = sampleIndex()
    const list = collectSubtree(idx.entries, ['work'])
    expect(list.map((e) => e.id).sort()).toEqual(['doc', 'doc2', 'sub', 'work'])
  })

  test('lists my-drive, starred, recent, trash, and global search cleanly', () => {
    const idx = sampleIndex()

    const root = listVisibleEntries(idx, { view: 'my-drive', folderId: null })
    expect(root.map((i) => i.entry.id)).toEqual(['work'])

    // Natural numeric sort puts spec-2.md before spec-10.md
    const specs = listVisibleEntries(idx, { view: 'my-drive', folderId: 'sub', sortBy: 'name', sortDir: 'asc' })
    expect(specs.map((i) => i.entry.name)).toEqual(['spec-2.md', 'spec-10.md'])

    const starred = listVisibleEntries(idx, { view: 'starred', folderId: null })
    expect(starred.map((i) => i.entry.id)).toEqual(['work', 'doc'])

    const recent = listVisibleEntries(idx, { view: 'recent', folderId: null, sortBy: 'modified', sortDir: 'desc' })
    expect(recent.map((i) => i.entry.id)).toEqual(['doc', 'doc2'])

    const trash = listVisibleEntries(idx, { view: 'trash', folderId: null })
    expect(trash.map((i) => i.entry.id)).toEqual(['trashedDir'])

    const search = listVisibleEntries(idx, { view: 'my-drive', folderId: null, query: 'spec-10' })
    expect(search).toHaveLength(1)
    expect(search[0]?.locationLabel).toBe('My Drive / Work / Specs')

    // Missing parentId recovers into My Drive root so files are never stranded invisible
    idx.entries.orphan = {
      id: 'orphan',
      kind: 'file',
      parentId: 'deleted-parent',
      name: 'stranded.txt',
      mime: 'text/plain',
      size: 5,
      url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000004',
      key: 'D'.repeat(43),
      createdAt: 70,
      updatedAt: 70,
    }
    const rootWithOrphan = listVisibleEntries(idx, { view: 'my-drive', folderId: null })
    expect(rootWithOrphan.map((i) => i.entry.id)).toContain('orphan')
  })

  test('resolves restore parent to root when parent is missing or trashed', () => {
    const idx = sampleIndex()
    expect(resolveRestoreParent(idx.entries, idx.entries.trashedChild!)).toBeNull()
    expect(resolveRestoreParent(idx.entries, idx.entries.doc!)).toBe('sub')
  })

  test('deduplicates zip paths and strips traversal segments', () => {
    const out = deduplicateZipPaths([
      { id: '1', path: '../Work/report.pdf' },
      { id: '2', path: 'Work/report.pdf' },
      { id: '3', path: 'Work/REPORT.PDF' },
      { id: '4', path: '..' },
    ])
    expect(out.map((x) => x.archivePath)).toEqual([
      'unnamed/Work/report.pdf',
      'Work/report.pdf',
      'Work/REPORT (1).PDF',
      'unnamed',
    ])
  })

  test('formats decimal bytes, counts objects, and guesses mime types', () => {
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1_500_000)).toBe('1.5 MB')
    expect(formatBytes(1_000_000_000)).toBe('1.0 GB')
    expect(countStoredObjects(sampleIndex())).toBe(3)
    expect(guessMimeFromName('photo.webp', '')).toBe('image/webp')
    expect(guessMimeFromName('script.ts', 'application/octet-stream')).toBe('text/typescript')
  })
})
