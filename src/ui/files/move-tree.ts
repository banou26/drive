import type { Id, LibraryView, Node } from '../../domain/types'

import { childrenOf, pathOf, subtreeOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import { compareRows } from './listing'

/** One drawn folder of the Move tree. `id` null is the root. */
export type TreeRow = { id: Id | null, name: string, depth: number, expandable: boolean }

const byName = compareRows({ key: 'name', dir: 'asc' })

const targets = (view: LibraryView, parentId: Id | null, excluded: ReadonlySet<Id>): Node[] =>
  childrenOf(view, parentId).filter(node => !isFile(node) && node.trashedAt === null && !excluded.has(node.id))

const hasTargets = (view: LibraryView, parentId: Id | null, excluded: ReadonlySet<Id>) =>
  childrenOf(view, parentId).some(node => !isFile(node) && node.trashedAt === null && !excluded.has(node.id))

/** The folders that can take `ids`, depth first by name, descending only into `expanded`, the moved nodes left out. */
export const treeRows = (view: LibraryView, ids: readonly Id[], expanded: ReadonlySet<Id | null>): TreeRow[] => {
  const excluded = new Set(subtreeOf(view, ids))
  const rows: TreeRow[] = [{ id: null, name: 'Files', depth: 0, expandable: hasTargets(view, null, excluded) }]
  const walk = (parentId: Id | null, depth: number) => {
    const sorted = targets(view, parentId, excluded).map(node => ({ node, date: 0, size: null })).sort(byName)
    for (const { node } of sorted) {
      rows.push({ id: node.id, name: node.name, depth, expandable: hasTargets(view, node.id, excluded) })
      if (expanded.has(node.id)) walk(node.id, depth + 1)
    }
  }
  if (expanded.has(null)) walk(null, 1)
  return rows
}

/** The root and every folder down to `here`, so the tree opens on the current location. */
export const pathTo = (view: LibraryView, here: Id | null | undefined): Set<Id | null> =>
  new Set([null, ...(here ? pathOf(view, here).map(node => node.id) : [])])
