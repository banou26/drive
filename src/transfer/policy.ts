import type { Backend, Place } from '../backends/port'
import type { Content, FileNode, Id, LibraryView, Replica } from '../domain/types'

import { isPack, packsOf } from '../domain/photos'
import { isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'

export { readOrder } from '../backends/open'

export type MissingCopy = { content: Content, target: string }

export type MisplacedCopy = { content: Content, replica: Replica, place: Place }

/** Where every content should be stored: the primary first, then each mirror, then FKN when it mirrors. Each once. */
export const targetsOf = (view: LibraryView): string[] => {
  const { primary, fknMirror } = view.storage
  const targets = [primary === FKN_BACKEND || view.backends.has(primary) ? primary : FKN_BACKEND]
  const mirrors = [...view.backends.values()].filter(entry => entry.mirror).map(entry => entry.id).sort()
  for (const id of [...mirrors, ...(fknMirror ? [FKN_BACKEND] : [])]) if (!targets.includes(id)) targets.push(id)
  return targets
}

const placing = new WeakMap<LibraryView, Map<Id, FileNode>>()

const placingFiles = (view: LibraryView): Map<Id, FileNode> => {
  const cached = placing.get(view)
  if (cached) return cached
  const files = new Map<Id, FileNode>()
  for (const node of view.nodes.values()) {
    if (!isFile(node) || isTrashed(view, node.id)) continue
    const current = files.get(node.contentId)
    if (!current || node.id < current.id) files.set(node.contentId, node)
  }
  placing.set(view, files)
  return files
}

const placeOfFile = (view: LibraryView, file: FileNode): Place =>
  ({ path: pathOf(view, file.id).map(node => node.name).join('/'), tag: file.id.slice(0, 8) })

/** Where a readable copy of a pack belongs. */
export const placeOfPack = (packId: Id): Place => ({ path: `.drive/thumbs/${packId}`, tag: packId.slice(0, 8) })

const referenced = new WeakMap<LibraryView, Set<Id>>()

const referencedContents = (view: LibraryView): Set<Id> => {
  const cached = referenced.get(view)
  if (cached) return cached
  const ids = new Set<Id>()
  for (const node of view.nodes.values()) if (isFile(node)) ids.add(node.contentId)
  referenced.set(view, ids)
  return ids
}

const packOf = (view: LibraryView, id: Id): Content | undefined => {
  const content = view.contents.get(id)
  return content && isPack(content) && !referencedContents(view).has(id) ? content : undefined
}

/** Where a readable copy of the content belongs, `null` when no untrashed file references it and it is no pack. */
export const placeOf = (view: LibraryView, contentId: Id): Place | null => {
  const file = placingFiles(view).get(contentId)
  if (file) return placeOfFile(view, file)
  return packOf(view, contentId) ? placeOfPack(contentId) : null
}

const lives = new WeakMap<LibraryView, Content[]>()

/** The contents an untrashed file references, and the packs their thumbs use. Only these get new copies or are moved. */
export const liveContents = (view: LibraryView): Content[] => {
  const cached = lives.get(view)
  if (cached) return cached
  const contents = [...placingFiles(view).keys()].flatMap(id => view.contents.get(id) ?? [])
  const packs = new Set(contents.flatMap(packsOf))
  const live = [...contents, ...[...packs].sort().flatMap(id => packOf(view, id) ?? [])]
  lives.set(view, live)
  return live
}

export const missingCopies = (view: LibraryView): MissingCopy[] => {
  const targets = targetsOf(view)
  return liveContents(view).flatMap(content => targets
    .filter(target => !content.omitted?.includes(target) && !content.replicas.some(replica => replica.backendId === target))
    .map(target => ({ content, target })))
}

export const misplacedCopies = (view: LibraryView, backends: ReadonlyMap<string, Backend>): MisplacedCopy[] =>
  liveContents(view).flatMap(content => {
    const place = placeOf(view, content.id)
    if (!place) return []
    return content.replicas
      .filter(replica => backends.get(replica.backendId)?.inPlace?.(replica, place) === false)
      .map(replica => ({ content, replica, place }))
  })
