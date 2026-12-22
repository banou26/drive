import type { Health } from '../backends/open'
import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Parts } from './purge'

import { exposure } from '../domain/share-manifest'
import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'
import { isTaken, targetsOf } from './policy'
import { withdraw } from './purge'
import { drop, replicate } from './reconcile'

/** Makes the FKN copy a share link reaches when the file's content has none. Nothing for a folder or a missing file. */
export const prepareShare = async (parts: Parts, fileId: Id, health?: Health): Promise<void> => {
  const view = parts.library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  if (!content || content.replicas.some(replica => replica.backendId === FKN_BACKEND)) return
  await replicate(parts, content, FKN_BACKEND, health)
}

/**
 * Takes the FKN copy of a content out of every link that named it. Since a key cannot be taken back, the copy is stored
 * again under a fresh key of its own, leaving the content's key for every other copy; when FKN is not a target and
 * another copy stays, the FKN copy goes instead. `also` goes in the same commit, and the old copy is removed only once
 * that commit is stored.
 */
export const rekey = async (parts: Parts, contentId: Id, also: readonly Draft[] = []): Promise<void> => {
  const { library, backends } = parts
  const view = library.view()
  const content = view.contents.get(contentId)
  const backend = backends().get(FKN_BACKEND)
  const old = content?.replicas.find(replica => replica.backendId === FKN_BACKEND)
  if (!content || !backend || !old) throw platformError('not-found', 'This file has no shared copy.')
  const wanted = targetsOf(view).includes(FKN_BACKEND) && !content.omitted?.includes(FKN_BACKEND)
  if (!wanted && await withdraw(parts, FKN_BACKEND, [contentId], { also }) > 0) {
    // Not left to the next pass, which may be days away: until then the link would still open.
    if (!isTaken(library.view(), old)) await backend.remove(old).catch(() => {})
    return
  }
  const source = await backend.open(old, old.key ?? content.key)
  const { replica: { backendId, ...replica }, key } = await backend.put({ size: source.size, stream: source.read(0, source.size) })
  await library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v: { ...replica, key } }, ...also])
  await drop(library, backend, content, old)
}

/**
 * Ends a file's share link. While another live link still names the content (another shared file of the same bytes, or
 * a folder or album link that is not ending), only the link ends and the copy keeps its key. Otherwise see `rekey`.
 */
export const stopSharing = async (parts: Parts, fileId: Id): Promise<void> => {
  const view = parts.library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  const unshare: Draft = { e: 'file', id: fileId, g: 'share', v: null }
  if (!node || !content || !content.replicas.some(replica => replica.backendId === FKN_BACKEND)) {
    throw platformError('not-found', 'This file has no shared copy.')
  }
  if (node.sharedAt === null) return
  if ([...exposure(view).get(content.id) ?? []].some(id => id !== fileId)) return parts.library.commit([unshare])
  await rekey(parts, content.id, [unshare])
}
