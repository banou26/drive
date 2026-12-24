import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, FileNode, Id, LibraryView } from '../domain/types'
import type { Library } from '../library/library'

import { packsInUse } from '../domain/photos'
import { fknCopy, isChange, isLinked, linkedOf, linkName, originalOf } from '../domain/share-manifest'
import { expiredTrash, isTrashed, subtreeOf } from '../domain/tree'
import { FKN_BACKEND, isFile, TRASH_RETENTION_MS } from '../domain/types'
import { platformError } from '../platform/port'
import { isAdded, isLeaving, isPassing, leave, leaveCopy, pass, referencedContents } from './policy'

/** The library, the backends its current view names, what is random but the same each time the app opens on this device, and the clock. */
export type Parts = { library: Library, backends: () => ReadonlyMap<string, Backend>, seed?: string, now?: () => number }

/**
 * The link of a deleted file as one that is ending, so that `finishEnding` takes the copy it opened out of its reach: a
 * file of the same bytes that stays goes on using that copy.
 */
const endedLink = (file: FileNode, manifest: { locator: string, key: string }): Draft[] => {
  const { id: target, name, sharedAt } = file
  const id = crypto.randomUUID()
  return [
    { e: 'share', id, g: 'info', v: {
      kind: 'folder', target, name: linkName(name), madeAt: sharedAt ?? 0, count: 1, manifest, pack: null, exposed: [[linkedOf(file), manifest.locator]],
    } },
    { e: 'share', id, g: 'ending', v: true },
  ]
}

/**
 * Deletes the nodes of `ids` and everything under them for good, and marks every content and every pack of small
 * pictures that nothing needs after that as leaving. The reconciler removes the copies of those, on this device or on
 * another, and ends each with its last copy. One without a copy ends here.
 *
 * Of two computers that change a file at once one comes first, without knowing of the other. That one makes a file of its
 * own from its version once it is back, so such a version waits as long as a file in the trash does.
 */
export const purge = async ({ library, now = Date.now }: Parts, ids: readonly Id[]): Promise<void> => {
  const view = library.view()
  const used = referencedContents(view)
  const isAwaited = ({ id }: Content) => isChange(id) && !used.has(id) && now() - (library.madeAt(id) ?? 0) < TRASH_RETENTION_MS
  const subtree = new Set(subtreeOf(view, ids))
  const after = { ...view, nodes: new Map([...view.nodes].filter(([id]) => !subtree.has(id))) }
  const files = referencedContents(after)
  const packs = packsInUse(after)
  const drafts: Draft[] = [...subtree].map(id => {
    const node = view.nodes.get(id)
    return { e: node && isFile(node) ? 'file' : 'folder', id, g: 'dead', v: true }
  })
  for (const id of subtree) {
    const node = view.nodes.get(id)
    if (!node || !isFile(node) || node.sharedAt === null || !files.has(linkedOf(node))) continue
    const copy = fknCopy(view, linkedOf(node))
    if (copy) drafts.push(...endedLink(node, copy))
  }
  for (const content of view.contents.values()) {
    if (files.has(content.id) || packs.has(content.id) || originalOf(content.id) !== null || isAwaited(content)) continue
    const stored = content.replicas.some(({ backendId }) => isAdded(view, backendId))
    if (!stored) drafts.push({ e: 'content', id: content.id, g: 'dead', v: true })
    else if (!isLeaving(content)) drafts.push(leave(content.id))
  }
  if (drafts.length > 0) await library.commit(drafts)
}

/**
 * Leaves the copies that the contents `ids` have on `backendId` to the reconciler to remove, but never a last one, and
 * answers how many contents another copy stays for. `also` goes in the same commit when there is any. A copy is marked
 * as `omit` first and looked at again once that is stored: of two devices that take the last two copies at once, one
 * sees the other's mark. An FKN copy stays when a live link opens it, but for that of the file `ending`, and one for which
 * `isDone` is no longer true. `lasting` leaves the marks, so that no new copy is made there.
 */
export const withdraw = async (
  { library }: Parts,
  backendId: string,
  ids: readonly Id[],
  { lasting = false, also = [], ending, isDone = () => true }: {
    lasting?: boolean, also?: readonly Draft[], ending?: Id, isDone?: (view: LibraryView, content: Content) => boolean
  } = {},
): Promise<number> => {
  const omit = (id: Id, v: boolean): Draft => ({ e: 'content', id, g: 'omit', k: backendId, v })
  await library.commit(ids.map(id => omit(id, true)))
  await library.sync()
  const view = library.view()
  const seen = library.status() === 'ready'
  const kept = ids.flatMap(id => view.contents.get(id) ?? []).filter(content => {
    const { id, replicas, omitted = [] } = content
    // Whoever has taken the mark back since asks for the copy again.
    const isAsked = !omitted.includes(backendId) && replicas.some(replica => replica.backendId === backendId)
    const isOpened = backendId === FKN_BACKEND && isLinked(view, id, ending)
    return seen && !isAsked && !isOpened && isDone(view, content) && replicas.some(({ backendId: other }) => other !== backendId && isAdded(view, other) && !omitted.includes(other))
  })
  const marked = new Set(lasting ? kept.map(({ id }) => id) : [])
  await library.commit([
    ...kept.flatMap(content => content.replicas.filter(replica => replica.backendId === backendId).flatMap((replica): Draft[] =>
      [{ e: 'content', id: content.id, g: 'replica', k: backendId, v: null }, ...leaveCopy(content, replica)])),
    ...kept.filter(content => isPassing(content, backendId)).map(({ id }) => pass(id, backendId, false)),
    ...ids.filter(id => !marked.has(id)).map(id => omit(id, false)),
    ...(kept.length > 0 ? also : []),
  ])
  if (!seen) throw platformError('unavailable', 'Storage cannot be reached.')
  return kept.length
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
