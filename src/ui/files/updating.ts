import type { ProviderUpdate } from '../../app/providers'
import type { FileNode, Id, LibraryView, Node } from '../../domain/types'
import type { Row } from './listing'

import { providerInfoOf } from '../../domain/providers'
import { isTrashed } from '../../domain/tree'
import { isFile } from '../../domain/types'

/** One file actively copying or updating replicas on a storage provider, shown in the files view. */
export type UpdatingFile = {
  key: string
  rowId: Id
  contentId: Id | null
  name: string
  backendId: string
  providerName: string
  providerTag: string
}

const filesByContentCache = new WeakMap<ReadonlyMap<Id, Node>, ReadonlyMap<Id, FileNode>>()

const filesByContent = (view: LibraryView): ReadonlyMap<Id, FileNode> => {
  const cached = filesByContentCache.get(view.nodes)
  if (cached) return cached
  const index = new Map<Id, FileNode>()
  for (const node of view.nodes.values()) {
    if (!isFile(node) || isTrashed(view, node.id)) continue
    if (!index.has(node.contentId)) index.set(node.contentId, node)
  }
  filesByContentCache.set(view.nodes, index)
  return index
}

/** Merges explicit provider toggles/adopts with background reconciler work, deduplicated per content and backend. */
export const updatingFiles = (
  view: LibraryView,
  updates: readonly ProviderUpdate[],
  reconcileActive: ReadonlyMap<Id, string>,
): readonly UpdatingFile[] => {
  const items: UpdatingFile[] = []
  const seenPairs = new Set<string>()
  const seenKeys = new Set<string>()
  const info = (backendId: string) => providerInfoOf(view, backendId)

  for (const item of updates) {
    const key = `${item.rowId}\0${item.backendId}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    if (item.contentId !== null) seenPairs.add(`${item.contentId}\0${item.backendId}`)
    const provider = info(item.backendId)
    items.push({
      key,
      rowId: item.rowId,
      contentId: item.contentId,
      name: item.name,
      backendId: item.backendId,
      providerName: provider?.name ?? item.backendId,
      providerTag: provider?.tag ?? item.backendId,
    })
  }

  if (reconcileActive.size > 0) {
    const byContent = filesByContent(view)
    for (const [contentId, backendId] of reconcileActive) {
      const node = byContent.get(contentId)
      if (!node) continue
      const pair = `${contentId}\0${backendId}`
      if (seenPairs.has(pair)) continue
      seenPairs.add(pair)
      const provider = info(backendId)
      items.push({
        key: `${node.id}\0${backendId}`,
        rowId: node.id,
        contentId,
        name: node.name,
        backendId,
        providerName: provider?.name ?? backendId,
        providerTag: provider?.tag ?? backendId,
      })
    }
  }

  return items
}

export const updatingForRow = (row: Row, items: readonly UpdatingFile[]): UpdatingFile | undefined =>
  items.find(item =>
    item.rowId === row.node.id
    || (!row.crawled && isFile(row.node) && item.contentId === row.node.contentId))
