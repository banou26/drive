import type { Health } from '../backends/open'
import type { Id } from '../domain/types'
import type { Parts } from './purge'

import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'
import { targetsOf } from './policy'
import { replicate } from './reconcile'

/** Makes the FKN copy a share link reaches when the file's content has none. Nothing for a folder or a missing file. */
export const prepareShare = async (parts: Parts, fileId: Id, health?: Health): Promise<void> => {
  const view = parts.library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  if (!content || content.replicas.some(replica => replica.backendId === FKN_BACKEND)) return
  await replicate(parts, content, FKN_BACKEND, health)
}

/**
 * Ends a file's share link. While another file of the same content is still shared, only the link ends: the copy and
 * its key stay, since that other link uses them. Otherwise, when FKN is not a target and another copy exists, the FKN
 * copy is dropped with the link in one commit. Otherwise, since a key cannot be taken back, the FKN copy is stored again
 * under a fresh key of its own, and the new copy and the unshared file are one commit, leaving the content's key for
 * every other copy. Either way the old copy is removed only once that commit is stored.
 */
export const stopSharing = async ({ library, backends }: Parts, fileId: Id): Promise<void> => {
  const view = library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  const backend = backends().get(FKN_BACKEND)
  const old = content?.replicas.find(replica => replica.backendId === FKN_BACKEND)
  if (!node || !content || !backend || !old) throw platformError('not-found', 'This file has no shared copy.')
  if (node.sharedAt === null) return
  const linked = [...view.nodes.values()]
    .some(other => other.id !== fileId && isFile(other) && other.contentId === content.id && other.sharedAt !== null)
  if (linked) return library.commit([{ e: 'file', id: fileId, g: 'share', v: null }])
  if (!targetsOf(view).includes(FKN_BACKEND) && content.replicas.some(replica => replica.backendId !== FKN_BACKEND)) {
    await library.commit([
      { e: 'content', id: content.id, g: 'replica', k: FKN_BACKEND, v: null },
      { e: 'file', id: fileId, g: 'share', v: null },
    ])
    await backend.remove(old).catch(() => {})
    return
  }
  const source = await backend.open(old, old.key ?? content.key)
  const { replica: { backendId, ...replica }, key } = await backend.put({ size: source.size, stream: source.read(0, source.size) })
  await library.commit([
    { e: 'content', id: content.id, g: 'replica', k: backendId, v: { ...replica, key } },
    { e: 'file', id: fileId, g: 'share', v: null },
  ])
  await backend.remove(old).catch(() => {})
}
