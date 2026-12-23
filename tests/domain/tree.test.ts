// Parents are free registers, so missing parents, file parents and cycles happen and every device must draw one tree.
import type { FileNode, FolderNode, Node } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { childrenOf, expiredTrash, folderAt, isTrashed, parentOf, pathOf, subtreeOf, trashRoots } from '../../src/domain/tree'
import { TRASH_RETENTION_MS } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'

const folder = (id: string, parentId: string | null, trashedAt: number | null = null): FolderNode =>
  ({ id, parentId, name: id, createdAt: 0, starred: false, trashedAt, sharedAt: null })

const file = (id: string, parentId: string | null, trashedAt: number | null = null): FileNode =>
  ({ ...folder(id, parentId, trashedAt), contentId: 'c', modifiedAt: 0 })

const viewOf = (nodes: Node[]) => ({ ...emptyView(), rev: 1, nodes: new Map(nodes.map(node => [node.id, node])) })

const parents = (nodes: Node[]) => {
  const view = viewOf(nodes)
  return Object.fromEntries([...view.nodes.keys()].sort().map(id => [id, parentOf(view, id)]))
}

describe('parentOf', () => {
  test('a missing parent reads as the root', () => {
    expect(parents([folder('a', 'missing')])).toEqual({ a: null })
  })

  test('a parent that is a file reads as the root', () => {
    expect(parents([file('f', null), folder('a', 'f'), file('g', 'a')])).toEqual({ a: null, f: null, g: 'a' })
  })

  const twoCycle = [folder('b', 'a'), folder('a', 'b'), folder('x', 'b')]
  const threeCycle = [folder('c', 'a'), folder('a', 'b'), folder('b', 'c'), file('y', 'c')]

  test.for([
    ['a 2-cycle', twoCycle, { a: null, b: 'a', x: 'b' }],
    ['a 3-cycle', threeCycle, { a: null, b: 'c', c: 'a', y: 'c' }],
  ] as const)('%s sends its smallest id to the root, in every insertion order', ([, nodes, expected]) => {
    const orders = [nodes, [...nodes].reverse(), [...nodes.slice(1), ...nodes.slice(0, 1)]]
    for (const order of orders) expect(parents([...order])).toEqual(expected)
  })

  test('the root and a missing node have no parent', () => {
    expect(parentOf(viewOf([folder('a', null)]), 'a')).toBe(null)
    expect(parentOf(viewOf([]), 'nope')).toBe(null)
  })
})

describe('selectors', () => {
  const view = viewOf([folder('top', null), folder('mid', 'top'), file('leaf', 'mid'), file('b', 'top'), file('a', 'top')])

  test('childrenOf lists the effective children by id', () => {
    expect(childrenOf(view, 'top').map(node => node.id)).toEqual(['a', 'b', 'mid'])
    expect(childrenOf(view, null).map(node => node.id)).toEqual(['top'])
    expect(childrenOf(view, 'leaf')).toEqual([])
  })

  test('pathOf starts at the topmost ancestor', () => {
    expect(pathOf(view, 'leaf').map(node => node.id)).toEqual(['top', 'mid', 'leaf'])
    expect(pathOf(view, 'nope')).toEqual([])
  })

  test('subtreeOf lists each descendant once', () => {
    expect(subtreeOf(view, ['mid', 'top', 'leaf', 'nope']).sort()).toEqual(['a', 'b', 'leaf', 'mid', 'top'])
    expect(subtreeOf(view, ['mid'])).toEqual(['mid', 'leaf'])
  })

  test('subtreeOf takes a folder of 200,000 files', () => {
    const files = Array.from({ length: 200_000 }, (_, index) => file(`f${index}`, 'photos'))
    expect(subtreeOf(viewOf([folder('photos', null), ...files]), ['photos'])).toHaveLength(200_001)
  })
})

test('folderAt finds a live folder by the names on the way to it', () => {
  const view = viewOf([folder('a', null), folder('b', 'a'), folder('gone', 'a', 5), file('f', 'a'), folder('c', 'b')])
  expect(['', 'a', 'a/b', 'a/b/c', 'b', 'a/gone', 'a/f', 'a/b/x'].map(path => folderAt(view, path)))
    .toEqual([null, 'a', 'b', 'c', undefined, undefined, undefined, undefined])
})

describe('trash', () => {
  const now = 1_000 * TRASH_RETENTION_MS
  const view = viewOf([
    folder('bin', null, now - 10),
    folder('inner', 'bin'),
    file('own', 'inner', now - 5),
    file('loose', null, now - TRASH_RETENTION_MS),
    file('fresh', null, now - TRASH_RETENTION_MS + 1),
    file('kept', null),
  ])

  test('a node is trashed through an effective ancestor', () => {
    expect(isTrashed(view, 'inner')).toBe(true)
    expect(isTrashed(view, 'own')).toBe(true)
    expect(isTrashed(view, 'kept')).toBe(false)
  })

  test('trash roots have no trashed ancestor', () => {
    expect(trashRoots(view).map(node => node.id).sort()).toEqual(['bin', 'fresh', 'loose'])
  })

  test('trash expires at exactly the retention', () => {
    expect(expiredTrash(view, now).map(node => node.id)).toEqual(['loose'])
    expect(expiredTrash(view, now + 1).map(node => node.id).sort()).toEqual(['fresh', 'loose'])
  })
})
