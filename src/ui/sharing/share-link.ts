import type { Id, LibraryView } from '../../domain/types'

import { shareUrl } from '../../domain/share-codec'
import { fknCopy, linkedOf } from '../../domain/share-manifest'
import { isFile } from '../../domain/types'

/** The link of a shared file, or `null` while it has none. */
export const linkOf = (view: LibraryView, id: Id): string | null => {
  const node = view.nodes.get(id)
  if (!node || !isFile(node) || node.sharedAt === null) return null
  const copy = fknCopy(view, linkedOf(node))
  if (!copy) return null
  try {
    return shareUrl(location.origin, copy.locator, copy.key, node.name, 'file')
  } catch {
    return null
  }
}
