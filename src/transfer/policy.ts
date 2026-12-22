import type { Backend, Place } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, FileNode, Id, LibraryView, Replica } from '../domain/types'

import { placePath, taggedPath } from '../backends/place'
import { isPack, packsInUse, packsOf } from '../domain/photos'
import { isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'

export { readOrder } from '../backends/open'

export type MissingCopy = { content: Content, target: string }

export type MisplacedCopy = { content: Content, replica: Replica, place: Place }

export type LeavingCopy = { contentId: Id, replica: Replica }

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

export const referencedContents = (view: LibraryView): ReadonlySet<Id> => {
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

// An `omit` for no storage at all marks a content as leaving: every copy of it is to be removed, wherever it is.
const LEAVING = 'leaving'

export const isLeaving = (content: Content): boolean => content.omitted?.includes(LEAVING) ?? false

export const leave = (contentId: Id): Draft => ({ e: 'content', id: contentId, g: 'omit', k: LEAVING, v: true })

/** A copy that no content names any more, as a leaving content of its own. */
export const leaveCopy = ({ size, mime, key, sha256 }: Content, { backendId, ...replica }: Replica): Draft[] => {
  const id = crypto.randomUUID()
  return [
    { e: 'content', id, g: 'blob', v: { size, mime, key, ...(sha256 ? { sha256 } : {}) } },
    { e: 'content', id, g: 'replica', k: backendId, v: replica },
    leave(id),
  ]
}

const leavings = new WeakMap<LibraryView, Set<Id>>()

/** The contents that are leaving and that no file and no picture needs again. */
export const leavingContents = (view: LibraryView): ReadonlySet<Id> => {
  const cached = leavings.get(view)
  if (cached) return cached
  const files = referencedContents(view)
  const packs = packsInUse(view)
  const left = new Set([...view.contents.values()].filter(content => isLeaving(content) && !files.has(content.id) && !packs.has(content.id)).map(({ id }) => id))
  leavings.set(view, left)
  return left
}

/** Every copy of them, those another device made before it heard of the deletion too. */
export const leavingCopies = (view: LibraryView): LeavingCopy[] =>
  [...leavingContents(view)].flatMap(contentId => (view.contents.get(contentId)?.replicas ?? []).map(replica => ({ contentId, replica })))

const places = new WeakMap<LibraryView, Set<string>>()

/** Whether a content that stays has a copy at the very place of this one. */
export const isTaken = (view: LibraryView, { backendId, locator }: Replica): boolean => {
  let taken = places.get(view)
  if (!taken) {
    const left = leavingContents(view)
    taken = new Set([...view.contents.values()].flatMap(({ id, replicas }) =>
      (left.has(id) ? [] : replicas.map(replica => `${replica.backendId}\0${replica.locator}`))))
    places.set(view, taken)
  }
  return taken.has(`${backendId}\0${locator}`)
}

/**
 * `place` for a new copy, its path taken while any content names it: one that is leaving may be gone from there, and
 * whoever still removes it could not tell the new copy from it. Throws while the tagged path has such a name too.
 */
export const freePlace = (view: LibraryView, backendId: string, place: Place): Place => {
  if (view.backends.get(backendId)?.encrypted !== false) return place
  const isNamed = (path: string) =>
    [...view.contents.values()].some(({ replicas }) => replicas.some(replica => replica.backendId === backendId && replica.locator === path))
  const path = placePath(place.path)
  const taken = isNamed(path)
  if (taken && isNamed(taggedPath(path, place.tag))) throw platformError('not-found', 'There is no place for this copy yet.')
  return { ...place, taken }
}

export const misplacedCopies = (view: LibraryView, backends: ReadonlyMap<string, Backend>): MisplacedCopy[] =>
  liveContents(view).flatMap(content => {
    const place = placeOf(view, content.id)
    if (!place) return []
    return content.replicas
      .filter(replica => backends.get(replica.backendId)?.inPlace?.(replica, place) === false)
      .map(replica => ({ content, replica, place }))
  })
