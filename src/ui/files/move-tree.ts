import type { Id, LibraryView, Node } from '../../domain/types'

import { crawledFolderId, parseCrawledFolderId } from '../../domain/crawl'
import { childrenOf, pathOf, subtreeOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import { shownFolder } from './listed'
import { compareRows } from './listing'
import { folderNode } from './unified'

/** One drawn folder of the Move tree. `id` null is the root. */
export type TreeRow = { id: Id | null, name: string, depth: number, expandable: boolean }

const byName = compareRows({ key: 'name', dir: 'asc' })

const NONE: ReadonlySet<string> = new Set()

/**
 * The folders that can take `ids`, depth first by name, descending only into `expanded`, the moved ones left out. `beside`
 * holds the paths of folders on added storage. One that Drive has too is drawn once, as that of Drive.
 */
export const treeRows = (view: LibraryView, ids: readonly Id[], expanded: ReadonlySet<Id | null>, beside = NONE): TreeRow[] => {
  const excluded = new Set([...ids, ...subtreeOf(view, ids)])
  const under = Map.groupBy(beside, path => path.slice(0, Math.max(0, path.lastIndexOf('/'))))
  const foldersIn = (parent: Id | null, path: string): Node[] => {
    const own = childrenOf(view, parent).filter(node => !isFile(node) && node.trashedAt === null)
    const names = new Set(own.map(({ name }) => name))
    const listed = (under.get(path) ?? []).map(each => folderNode(crawledFolderId(each), each.slice(each.lastIndexOf('/') + 1), 0))
    return [...own, ...listed.filter(({ name }) => !names.has(name))].filter(({ id }) => !excluded.has(id))
  }
  const rows: TreeRow[] = []
  const walk = (id: Id | null, name: string, path: string, depth: number) => {
    const folders = foldersIn(id, path)
    rows.push({ id, name, depth, expandable: folders.length > 0 })
    if (!expanded.has(id)) return
    for (const { node } of folders.map(each => ({ node: each, date: 0, size: null })).sort(byName)) {
      walk(node.id, node.name, path === '' ? node.name : `${path}/${node.name}`, depth + 1)
    }
  }
  walk(null, 'Files', '', 0)
  return rows
}

/** The root and every folder down to `here`, so the tree opens on the current location. */
export const pathTo = (view: LibraryView, here: Id | null | undefined): Set<Id | null> => {
  const listed = here ? parseCrawledFolderId(here) : null
  if (listed === null) return new Set([null, ...(here ? pathOf(view, here).map(node => node.id) : [])])
  return new Set([null, ...listed.split('/').map((_, at, names) => shownFolder(view, names.slice(0, at + 1).join('/')))])
}
