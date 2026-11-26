import type { Id } from '../domain/types'
import type { Parts } from './purge'

import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'

/**
 * Ends a file's share link. A key cannot be taken back, so the bytes are stored again under a fresh key, and the new
 * key, the new copy and the unshared file are one commit. The old copy is removed only once that commit is stored.
 */
export const stopSharing = async ({ library, backends }: Parts, fileId: Id): Promise<void> => {
  const view = library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  const backend = backends.get(FKN_BACKEND)
  const old = content?.replicas.find(replica => replica.backendId === FKN_BACKEND)
  if (!node || !content || !backend || !old) throw platformError('not-found', 'This file has no shared copy.')
  if (node.sharedAt === null) return
  const source = await backend.open(old, content.key)
  const { replica: { backendId, ...replica }, key } = await backend.put({ size: source.size, stream: source.read(0, source.size) })
  const { size, mime, sha256 } = content
  await library.commit([
    { e: 'content', id: content.id, g: 'blob', v: { size, mime, key, ...(sha256 === undefined ? {} : { sha256 }) } },
    { e: 'content', id: content.id, g: 'replica', k: backendId, v: replica },
    { e: 'file', id: fileId, g: 'share', v: null },
  ])
  await backend.remove(old).catch(() => {})
}
