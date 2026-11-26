import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'

import { isPack, packsInUse } from '../domain/photos'
import { expiredTrash, subtreeOf } from '../domain/tree'
import { isFile } from '../domain/types'
import { pool } from '../library/sync'

/** The library and the backends its current view names. */
export type Parts = { library: Library, backends: () => ReadonlyMap<string, Backend> }

const REMOVERS = 5

/**
 * Deletes the nodes of `ids` and everything under them for good, the contents only they reference, and the packs no
 * remaining content's thumbs use. The deletion is stored before any byte is removed, so a failure in between leaves
 * bytes nothing references, never a file with none.
 */
export const purge = async ({ library, backends }: Parts, ids: readonly Id[]): Promise<void> => {
  const view = library.view()
  const subtree = new Set(subtreeOf(view, ids))
  const contents = new Set<Id>()
  for (const id of subtree) {
    const node = view.nodes.get(id)
    if (node && isFile(node)) contents.add(node.contentId)
  }
  for (const node of view.nodes.values()) if (!subtree.has(node.id) && isFile(node)) contents.delete(node.contentId)
  const after = { ...view, nodes: new Map([...view.nodes].filter(([id]) => !subtree.has(id))) }
  const used = packsInUse(after)
  const referenced = new Set([...view.nodes.values()].flatMap(node => (isFile(node) ? [node.contentId] : [])))
  for (const content of view.contents.values()) {
    if (isPack(content) && !referenced.has(content.id) && !used.has(content.id)) contents.add(content.id)
  }
  const drafts: Draft[] = [...subtree].map(id => {
    const node = view.nodes.get(id)
    return { e: node && isFile(node) ? 'file' : 'folder', id, g: 'dead', v: true }
  })
  for (const id of contents) drafts.push({ e: 'content', id, g: 'dead', v: true })
  if (drafts.length === 0) return
  const replicas = [...contents].flatMap(id => view.contents.get(id)?.replicas ?? [])
  await library.commit(drafts)
  const stores = backends()
  await pool(replicas, REMOVERS, replica => stores.get(replica.backendId)?.remove(replica).catch(() => {}) ?? Promise.resolve())
}

/** Purges what has sat in the trash for the whole retention period. */
export const sweepTrash = (parts: Parts, now: number): Promise<void> =>
  purge(parts, expiredTrash(parts.library.view(), now).map(node => node.id))
