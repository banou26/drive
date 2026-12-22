import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'

import { packsInUse } from '../domain/photos'
import { expiredTrash, isTrashed, subtreeOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'
import { isLeaving, leave, referencedContents } from './policy'

/** The library and the backends its current view names. */
export type Parts = { library: Library, backends: () => ReadonlyMap<string, Backend> }

/**
 * Deletes the nodes of `ids` and everything under them for good, and marks every content and every pack of small
 * pictures that nothing needs after that as leaving. The reconciler removes the copies of those, on this device or on
 * another, and ends each with its last copy. One without a copy ends here.
 */
export const purge = async ({ library }: Parts, ids: readonly Id[]): Promise<void> => {
  const view = library.view()
  const subtree = new Set(subtreeOf(view, ids))
  const after = { ...view, nodes: new Map([...view.nodes].filter(([id]) => !subtree.has(id))) }
  const files = referencedContents(after)
  const packs = packsInUse(after)
  const drafts: Draft[] = [...subtree].map(id => {
    const node = view.nodes.get(id)
    return { e: node && isFile(node) ? 'file' : 'folder', id, g: 'dead', v: true }
  })
  for (const content of view.contents.values()) {
    if (files.has(content.id) || packs.has(content.id)) continue
    const stored = content.replicas.some(({ backendId }) => backendId === FKN_BACKEND || view.backends.has(backendId))
    if (!stored) drafts.push({ e: 'content', id: content.id, g: 'dead', v: true })
    else if (!isLeaving(content)) drafts.push(leave(content.id))
  }
  if (drafts.length > 0) await library.commit(drafts)
}

/** Purges those of `ids` that are still in the trash after a sync, and none without one: another device may have restored some since. */
export const purgeTrash = async (parts: Parts, ids: readonly Id[]): Promise<void> => {
  await parts.library.sync()
  if (parts.library.status() !== 'ready') throw platformError('unavailable', 'Storage cannot be reached.')
  const view = parts.library.view()
  await purge(parts, ids.filter(id => isTrashed(view, id)))
}

/** Purges what has sat in the trash for the whole retention period. */
export const sweepTrash = (parts: Parts, now: number): Promise<void> =>
  purge(parts, expiredTrash(parts.library.view(), now).map(node => node.id))
