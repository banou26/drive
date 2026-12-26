import type { Backend, Place } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, FileNode, Id, LibraryView, Replica } from '../domain/types'

import { placePath, taggedPath, tagOf } from '../backends/place'
import { folded } from '../domain/name'
import { isPack, packsInUse, packsOf } from '../domain/photos'
import { exposure, firstOf, originalOf } from '../domain/share-manifest'
import { isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'

export { readOrder } from '../backends/open'

export type MissingCopy = { content: Content, target: string }

export type MisplacedCopy = { content: Content, replica: Replica, place: Place }

export type LeavingCopy = { contentId: Id, replica: Replica }

/** Whether the person has this storage, FKN's own included. */
export const isAdded = (view: LibraryView, backendId: string) => backendId === FKN_BACKEND || view.backends.has(backendId)

/** The extension's hidden page cannot open another service's sign-in or storage frames. */
export const needsServicePage = (view: LibraryView) => view.backends.get(view.storage.primary)?.kind === 'site'

/** Where every content should be stored: the primary first, then each mirror, then FKN when it mirrors. Each once. */
export const targetsOf = (view: LibraryView): string[] => {
  const { primary, fknMirror } = view.storage
  const targets = [primary === FKN_BACKEND || view.backends.has(primary) ? primary : FKN_BACKEND]
  const mirrors = [...view.backends.values()].filter(entry => entry.mirror).map(entry => entry.id).sort()
  for (const id of [...mirrors, ...(fknMirror ? [FKN_BACKEND] : [])]) if (!targets.includes(id)) targets.push(id)
  return targets
}

/** Whether the settings ask for a copy of the content on `target`, and nobody has switched it off there. */
export const isWantedOn = (view: LibraryView, { omitted }: Content, target: string): boolean =>
  targetsOf(view).includes(target) && !omitted?.includes(target)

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

const placeOfFile = (view: LibraryView, file: FileNode): Place => ({ path: pathOf(view, file.id).map(node => node.name).join('/') })

/** Where a readable copy of a pack belongs. */
export const placeOfPack = (packId: Id): Place => ({ path: `.drive/thumbs/${packId}` })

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

/**
 * The copies to make. A file that is switched off wherever it could be, by two devices at once, is switched on again: where
 * it still has a copy, or else on the default storage.
 */
export const missingCopies = (view: LibraryView): MissingCopy[] => {
  const targets = targetsOf(view)
  return liveContents(view).flatMap(content => {
    const missing = targets.filter(target => !content.omitted?.includes(target) && !content.replicas.some(replica => replica.backendId === target))
    const last = content.replicas.find(({ backendId }) => isAdded(view, backendId))?.backendId ?? targets[0]
    const again = last !== undefined && missing.length === 0 && heldCopies(view).has(content.key) ? [last] : []
    return [...missing, ...again].map(target => ({ content, target }))
  })
}

// An `omit` for no storage at all says something of the content itself. `leaving`: every copy of it is to be removed,
// wherever it is. `passing-<storage>`: the copy there stays only until the storages of the settings have one, since an app
// saved the file on FKN or a person moved it into Drive from there. `here-<tag>`: the file is from the folder that one browser
// has for a storage, while another browser can have another folder for it.
const LEAVING = 'leaving'
const passingOn = (backendId: string) => `passing-${backendId}`
const hereIn = (backendId: string, seed = '') => `here-${tagOf(`${seed} ${backendId}`)}`

export const isPassing = (content: Content, backendId: string): boolean => content.omitted?.includes(passingOn(backendId)) ?? false

export const pass = (contentId: Id, backendId: string, v: boolean): Draft => ({ e: 'content', id: contentId, g: 'omit', k: passingOn(backendId), v })

/** Whether the content is a file of the folder that this browser, told by its `seed`, has for `backendId`. */
export const isHere = (content: Content, backendId: string, seed?: string): boolean => content.omitted?.includes(hereIn(backendId, seed)) ?? false

export const liesHere = (contentId: Id, backendId: string, seed?: string): Draft => ({ e: 'content', id: contentId, g: 'omit', k: hereIn(backendId, seed), v: true })

/** Whether the copy on `backendId` has done its part: every storage of the settings has one, and no link opens it. */
export const isPassed = (view: LibraryView, content: Content, backendId: string): boolean => {
  if (!isPassing(content, backendId) || (backendId === FKN_BACKEND && exposure(view).has(content.id))) return false
  const targets = targetsOf(view)
  const wanted = targets.filter(target => !content.omitted?.includes(target))
  const held = new Set(content.replicas.map(replica => replica.backendId))
  return held.has(backendId) && !targets.includes(backendId) && wanted.length > 0 && wanted.every(target => held.has(target))
}

/** The contents that have such a copy, by its storage. */
export const passedContents = (view: LibraryView): Map<string, Id[]> => {
  const passed = new Map<string, Id[]>()
  for (const content of liveContents(view)) {
    for (const { backendId } of content.replicas) {
      if (!isPassed(view, content, backendId)) continue
      const ids = passed.get(backendId) ?? []
      ids.push(content.id)
      passed.set(backendId, ids)
    }
  }
  return passed
}

export const isLeaving = (content: Content): boolean => content.omitted?.includes(LEAVING) ?? false

export const leave = (contentId: Id): Draft => ({ e: 'content', id: contentId, g: 'omit', k: LEAVING, v: true })

/** What is said of a content that goes on for the next one of its file: not what is under way with a copy of this one. */
export const lastingMarks = ({ omitted = [] }: Content): string[] => omitted.filter(key => key !== LEAVING && !key.startsWith('gone-'))

type Spot = Pick<Replica, 'backendId' | 'locator'>

/** Whether the content still has this very copy: another device may have ended it or moved it. */
export const hasCopy = (content: Content | undefined, { backendId, locator }: Spot): boolean =>
  content?.replicas.some(replica => replica.backendId === backendId && replica.locator === locator) ?? false

const placeKey = ({ backendId, locator }: Spot) => `${backendId}\0${folded(locator)}`

const goneFrom = (spot: Spot) => `gone-${tagOf(placeKey(spot))}`

/** Whether the copy of a leaving content at this place is removed already, though the name is still taken. */
export const isGone = (content: Content | undefined, spot: Spot): boolean => content?.omitted?.includes(goneFrom(spot)) ?? false

export const markGone = ({ contentId, replica }: LeavingCopy, v: boolean): Draft =>
  ({ e: 'content', id: contentId, g: 'omit', k: goneFrom(replica), v })

/** A copy that no content names any more, as a leaving content of its own. */
export const leaveCopy = ({ size, mime, key, sha256 }: Content, { backendId, ...replica }: Replica): Draft[] => {
  const id = crypto.randomUUID()
  return [
    { e: 'content', id, g: 'blob', v: { size, mime, key, ...(sha256 ? { sha256 } : {}) } },
    { e: 'content', id, g: 'replica', k: backendId, v: replica },
    leave(id),
  ]
}

const helds = new WeakMap<LibraryView, ReadonlyMap<string, readonly Replica[]>>()

/**
 * The copies that were taken off a file which has none left that stays, by the key of its content: two devices can take the
 * last two at once. They are not removed until the file has one that stays, which is made from them. The file does not get
 * one of them back: another device can be removing it.
 */
export const heldCopies = (view: LibraryView): ReadonlyMap<string, readonly Replica[]> => {
  const cached = helds.get(view)
  if (cached) return cached
  const held = new Map<string, Replica[]>()
  for (const id of referencedContents(view)) {
    const content = view.contents.get(id)
    const stays = ({ backendId }: Replica) => isAdded(view, backendId) && !content?.omitted?.includes(backendId)
    if (content && !content.replicas.some(stays)) held.set(content.key, [])
  }
  if (held.size > 0) for (const content of view.contents.values()) if (isLeaving(content)) held.get(content.key)?.push(...content.replicas)
  helds.set(view, held)
  return held
}

/** The content with every copy it can be read from, those that are held for it too. */
export const withHeld = (view: LibraryView, content: Content): Content => {
  const held = heldCopies(view).get(content.key) ?? []
  return held.length > 0 ? { ...content, replicas: [...content.replicas, ...held] } : content
}

const leavings = new WeakMap<LibraryView, Set<Id>>()

/**
 * The contents that are leaving and that no file and no picture needs again. The copy of a link needs no mark: it leaves
 * once no file has the original or no live link names it.
 */
export const leavingContents = (view: LibraryView): ReadonlySet<Id> => {
  const cached = leavings.get(view)
  if (cached) return cached
  const files = referencedContents(view)
  const firsts = new Set([...files].map(firstOf))
  const packs = packsInUse(view)
  const links = exposure(view)
  const held = heldCopies(view)
  const isLeft = (content: Content) => (originalOf(content.id) === null
    ? isLeaving(content) && !files.has(content.id) && !packs.has(content.id) && !held.has(content.key)
    : !firsts.has(firstOf(content.id)) || !links.has(content.id))
  const left = new Set([...view.contents.values()].filter(isLeft).map(({ id }) => id))
  leavings.set(view, left)
  return left
}

const openeds = new WeakMap<LibraryView, ReadonlySet<Id>>()

/** Those of them that a live link opens, whose file has gone on with a newer version. */
const openedContents = (view: LibraryView): ReadonlySet<Id> => {
  const cached = openeds.get(view)
  if (cached) return cached
  const [links, firsts] = [exposure(view), new Set([...referencedContents(view)].map(firstOf))]
  const opened = new Set([...leavingContents(view)].filter(id => links.has(id) && firsts.has(firstOf(id))))
  openeds.set(view, opened)
  return opened
}

/** Whether a copy of a content that is leaving goes now: the one on FKN stays for as long as a link opens it. */
export const isLeavingCopy = (view: LibraryView, { contentId, replica }: LeavingCopy): boolean =>
  leavingContents(view).has(contentId) && (replica.backendId !== FKN_BACKEND || !openedContents(view).has(contentId))

/** Every copy that goes, those another device made before it heard of the deletion too. */
export const leavingCopies = (view: LibraryView): LeavingCopy[] =>
  [...leavingContents(view)].flatMap(contentId => (view.contents.get(contentId)?.replicas ?? []).map(replica => ({ contentId, replica })))
    .filter(copy => isLeavingCopy(view, copy))

const places = new WeakMap<LibraryView, Map<string, boolean>>()

/** Every place a content has a copy at, and whether one that stays does. */
const placesOf = (view: LibraryView): ReadonlyMap<string, boolean> => {
  const cached = places.get(view)
  if (cached) return cached
  const left = leavingContents(view)
  const named = new Map<string, boolean>()
  for (const { id, replicas } of view.contents.values()) {
    for (const key of replicas.map(placeKey)) named.set(key, named.get(key) || !left.has(id))
  }
  places.set(view, named)
  return named
}

/** Whether any content has a copy at the very place of this one. */
export const isNamed = (view: LibraryView, spot: Spot): boolean => placesOf(view).has(placeKey(spot))

/** Whether one that stays does. */
export const isTaken = (view: LibraryView, replica: Replica): boolean => placesOf(view).get(placeKey(replica)) ?? false

/**
 * `place` for a new copy on `backendId`, its path taken while any content names it: one that is leaving may be gone from
 * there, and whoever still removes it could not tell the new copy from it. A tag whose name is taken is left out.
 */
export const placeFor = (view: LibraryView, backendId: string, { path, tag }: Place): Place => {
  const plain = placePath(path)
  const isTagFree = tag !== undefined && !isNamed(view, { backendId, locator: taggedPath(plain, tag) })
  return { path, taken: isNamed(view, { backendId, locator: plain }), ...(isTagFree ? { tag } : {}) }
}

/** The copies that lie where their file was before it moved, and files that moved into Drive on a storage of the settings itself. */
export const misplacedCopies = (view: LibraryView, backends: ReadonlyMap<string, Backend>): MisplacedCopy[] => {
  const targets = targetsOf(view)
  return liveContents(view).flatMap(content => {
    const place = placeOf(view, content.id)
    if (!place) return []
    const isMisplaced = (replica: Replica) => {
      const backend = backends.get(replica.backendId)
      // An encrypted copy is one that Drive made, and moving it would encrypt it once more.
      if (isPassing(content, replica.backendId) && !replica.encrypted) return backend?.move !== undefined && targets.includes(replica.backendId)
      return backend?.inPlace?.(replica, place) === false
    }
    return content.replicas.filter(isMisplaced).map(replica => ({ content, replica, place }))
  })
}
