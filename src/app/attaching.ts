import type { FileNode, Id, LibraryView, Share } from '../domain/types'

import { shareUrl } from '../domain/share-codec'
import { filesOfAlbum, filesOfFolder, fknCopy, linkedOf } from '../domain/share-manifest'
import { isTrashed } from '../domain/tree'
import { isFile, SHARE_MAX_FILES } from '../domain/types'

/** Something of the library that a link can open. */
export type Item = { kind: 'file' | Share['kind'], target: Id }

export type Link = { url: string, title: string }

// Not `location.origin`: a page of the package runs at an address of FKN's.
const SITE = 'https://drive.fkn.app'

export const keyOf = ({ kind, target }: Item): string => `${kind}:${target}`

/** The files an item holds, none once it is gone or in the trash. */
export const filesOf = (view: LibraryView, { kind, target }: Item): FileNode[] => {
  if (kind !== 'file') return (kind === 'folder' ? filesOfFolder : filesOfAlbum)(view, target).files
  const node = view.nodes.get(target)
  return node && isFile(node) && !isTrashed(view, target) ? [node] : []
}

/** What the link that opens an item now belongs to: the file itself, or a folder's or album's share. `null` while there is none. */
export const linkOf = (view: LibraryView, { kind, target }: Item): FileNode | Share | null => {
  if (kind !== 'file') return [...view.shares.values()].find(share => share.kind === kind && share.target === target && !share.ending) ?? null
  const node = view.nodes.get(target)
  return node && isFile(node) && node.sharedAt !== null && fknCopy(view, linkedOf(node)) ? node : null
}

/** The link that opens an item now, `null` while it has none. */
export const linkTo = (view: LibraryView, item: Item): Link | null => {
  const link = linkOf(view, item)
  if (!link) return null
  const [copy, kind] = 'manifest' in link ? [link.manifest, link.kind] as const : [fknCopy(view, linkedOf(link)), 'file'] as const
  return copy && { url: shareUrl(SITE, copy.locator, copy.key, link.name, kind), title: link.name }
}

export type Refusal = 'empty' | 'too-many' | 'elsewhere'

/** Why an item can have no link here, `null` when it can. A package cannot reach what lies only on storage a person added. */
export const refusalOf = (view: LibraryView, item: Item): Refusal | null => {
  const files = filesOf(view, item)
  if (files.length === 0) return 'empty'
  if (linkOf(view, item)) return null
  if (files.length > SHARE_MAX_FILES) return 'too-many'
  return files.every(file => fknCopy(view, file.contentId)) ? null : 'elsewhere'
}
