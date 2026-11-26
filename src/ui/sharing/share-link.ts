import type { Id, LibraryView } from '../../domain/types'

import { shareUrl } from '../../domain/share-codec'
import { FKN_BACKEND, isFile } from '../../domain/types'

/** The link of a shared file, or `null` while it has none. */
export const linkOf = (view: LibraryView, id: Id): string | null => {
  const node = view.nodes.get(id)
  if (!node || !isFile(node) || node.sharedAt === null) return null
  const content = view.contents.get(node.contentId)
  const replica = content?.replicas.find(each => each.backendId === FKN_BACKEND)
  if (!content || !replica) return null
  try {
    return shareUrl(location.origin, replica.locator, replica.key ?? content.key, node.name, 'file')
  } catch {
    return null
  }
}
