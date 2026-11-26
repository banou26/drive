import type { Backend, Place } from '../backends/port'
import type { Content, FileNode, Id, LibraryView, Replica } from '../domain/types'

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

/** Where a readable copy of the content belongs, `null` when no untrashed file references it. */
export const placeOf = (view: LibraryView, contentId: Id): Place | null => {
  const file = placingFiles(view).get(contentId)
  return file ? placeOfFile(view, file) : null
}

/** The contents an untrashed file references. Only these get new copies or are moved. */
export const liveContents = (view: LibraryView): Content[] =>
  [...placingFiles(view).keys()].flatMap(id => view.contents.get(id) ?? [])

export const missingCopies = (view: LibraryView): MissingCopy[] => {
  const targets = targetsOf(view)
  return liveContents(view).flatMap(content => targets
    .filter(target => !content.replicas.some(replica => replica.backendId === target))
    .map(target => ({ content, target })))
}

export const misplacedCopies = (view: LibraryView, backends: ReadonlyMap<string, Backend>): MisplacedCopy[] => {
  const files = placingFiles(view)
  return liveContents(view).flatMap(content => {
    const file = files.get(content.id)
    if (!file) return []
    const place = placeOfFile(view, file)
    return content.replicas
      .filter(replica => backends.get(replica.backendId)?.inPlace?.(replica, place) === false)
      .map(replica => ({ content, replica, place }))
  })
}
