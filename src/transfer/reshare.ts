import type { Health } from '../backends/open'
import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, Id, LibraryView, Replica, Share } from '../domain/types'
import type { Parts } from './purge'

import { readWhole } from '../backends/open'
import { fknCopy, isLinked, isPhoto, lastingCopy, linkCopyId, linkedOf, originalOf } from '../domain/share-manifest'
import { FKN_BACKEND, isFile } from '../domain/types'
import { patching, placePatches } from '../media/place'
import { errorCode, platformError } from '../platform/port'
import { isTaken, isWantedOn, leaveCopy, leavingContents } from './policy'
import { withdraw } from './purge'
import { drop, replicate } from './reconcile'

export const fknOf = (parts: Parts): Backend => {
  const fkn = parts.backends().get(FKN_BACKEND)
  if (!fkn) throw platformError('not-found', 'FKN storage is not available here.')
  return fkn
}

/** Whether the file could say where a photo was taken: a photo, a video, what lies beside one, or a file of no known type. */
export const mayHavePlace = (content: Content): boolean =>
  isPhoto(content) || /^(?:application\/(?:json|octet-stream|rdf\+xml|xml)|text\/xml)?$/.test(content.mime)

/** A copy that one link alone hands out, a content of its own, see `linkCopyId`. */
export type LinkCopy = { id: Id, locator: string, key: string, replica: Replica, drafts: Draft[] }

/**
 * Stores on FKN what a link to the file `name` hands out. Answers a copy when that is the link's own, which is in the
 * library once its `drafts` are committed: they must go with the link. Answers `null` when it is the FKN copy that the
 * content has, or gets here because the settings ask for one. Rejects when it cannot be told whether the file says where
 * it was taken, so nobody shares a place by accident.
 */
export const copyForLink = async (parts: Parts, content: Content, name: string, places: boolean, health?: Health): Promise<LinkCopy | null> => {
  const { library } = parts
  const isLooked = !places && mayHavePlace(content)
  const has = () => lastingCopy(library.view(), content.id) !== null
  if (!isLooked && has()) return null
  // That another file has taken the place of the copy shows only when all of it is read.
  const fail = (error: unknown): never => {
    throw platformError(errorCode(error) ?? 'not-found', `The file "${name}" cannot be read now.`)
  }
  // What lies at the place of a readable copy can be another file by now, so beside one on FKN only sealed ones are looked at.
  const known = has() ? { ...content, replicas: content.replicas.filter(replica => replica.encrypted) } : content
  const { replica: from, size, read, whole } = await readWhole(parts.backends(), known, health).catch(fail)
  const bytes = async (at: number, length: number) => new Uint8Array(await new Response(read(at, at + length)).arrayBuffer().catch(fail))
  const patches = isLooked ? await placePatches(bytes, size) : []
  if (!patches || (isLooked && patches.length === 0 && content.media?.place)) throw new Error(`The place could not be removed from "${name}".`)
  if (patches.length === 0) {
    // It makes none when there is one, nor of a file that is in the trash by now.
    if (isWantedOn(library.view(), content, FKN_BACKEND)) await replicate(parts, content, FKN_BACKEND, health).catch(fail)
    if (has()) return from.encrypted ? null : copyForLink(parts, library.view().contents.get(content.id) ?? content, name, places, health)
  }
  const { replica, key } = await fknOf(parts).put({ size, stream: whole().pipeThrough(patching(patches)) }).catch(fail)
  const { backendId, ...v } = replica
  const id = linkCopyId(content.id)
  return { id, locator: replica.locator, key, replica, drafts: [
    { e: 'content', id, g: 'blob', v: { size, mime: content.mime, key } },
    { e: 'content', id, g: 'replica', k: backendId, v },
  ] }
}

/**
 * Makes the link of a file, nothing when it has one that opens. The link opens the content's FKN copy, or one of its own
 * where nothing else keeps the file on FKN, and without `places` where it says where it was taken.
 */
export const shareFile = async (
  parts: Parts & { now: () => number },
  fileId: Id,
  { places = false }: { places?: boolean } = {},
  health?: Health,
): Promise<void> => {
  const { library } = parts
  /** The content to share, `null` once the file has a link. */
  const unshared = (): Content | null => {
    const view = library.view()
    const node = view.nodes.get(fileId)
    const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
    if (!node || !isFile(node) || !content) throw new Error('Only a file can be shared.')
    return node.sharedAt !== null && fknCopy(view, linkedOf(node)) ? null : content
  }
  const content = unshared()
  if (!content) return
  const copy = await copyForLink(parts, content, library.view().nodes.get(fileId)?.name ?? '', places, health)
  const discard = async () => {
    if (copy) await fknOf(parts).remove(copy.replica).catch(() => {})
  }
  try {
    // That can take minutes, and another tab or device may have shared or deleted the file meanwhile.
    await library.sync()
    if (!unshared()) return await discard()
    if (!copy && !lastingCopy(library.view(), content.id)) return await shareFile(parts, fileId, { places }, health)
    const at = parts.now()
    const kept = { ...(copy ? { copy: copy.id } : {}), ...(places && mayHavePlace(content) ? { places } : {}) }
    await library.commit([
      ...copy?.drafts ?? [],
      { e: 'file', id: fileId, g: 'share', v: kept.copy || kept.places ? { at, ...kept } : at },
    ])
  } catch (error) {
    await discard()
    throw error
  }
}

/**
 * Whether the copy that an ended link opened has to be taken out of its reach: it is still the content's FKN copy, and no
 * live link names it. The copies of a deleted file go by themselves, but not a link's own, which leaves because of this.
 */
export const isDue = (view: LibraryView, [contentId, locator]: Share['exposed'][number]): boolean =>
  fknCopy(view, contentId)?.locator === locator && !isLinked(view, contentId)
    && (originalOf(contentId) !== null || !leavingContents(view).has(contentId))

/**
 * Takes the FKN copy of a content out of the reach of the links that ended. Since a key cannot be taken back, the copy is
 * stored again under a fresh key of its own, leaving the content's key for every other copy; when FKN is not a target and
 * another copy stays, the FKN copy goes instead. The link of the file `fileId` ends in the same commit, which leaves the
 * old copy to the removals, and that is removed once it is stored. What only the link needs is removed first: a copy of its
 * own with its content, and the one of a version that its file has no more.
 */
export const rekey = async (parts: Parts, contentId: Id, fileId?: Id): Promise<void> => {
  const { library, backends } = parts
  const view = library.view()
  const content = view.contents.get(contentId)
  const backend = backends().get(FKN_BACKEND)
  const old = content?.replicas.find(replica => replica.backendId === FKN_BACKEND)
  if (!content || !backend || !old) throw platformError('not-found', 'This file has no shared copy.')
  const also: Draft[] = fileId === undefined ? [] : [{ e: 'file', id: fileId, g: 'share', v: null }]
  if (originalOf(contentId) !== null || leavingContents(view).has(contentId)) {
    await backend.remove(old)
    const isLast = content.replicas.length === 1
    return library.commit([isLast ? { e: 'content', id: contentId, g: 'dead', v: true } : { e: 'content', id: contentId, g: 'replica', k: FKN_BACKEND, v: null }, ...also])
  }
  const lasting = content.omitted?.includes(FKN_BACKEND)
  if (isWantedOn(view, content, FKN_BACKEND) || await withdraw(parts, FKN_BACKEND, [contentId], { lasting, also, ending: fileId }) === 0) {
    const source = await backend.open(old, old.key ?? content.key)
    const { replica, key } = await backend.put({ size: source.size, stream: source.read(0, source.size) })
    // That can take minutes, in which another device may have made a link that names the old copy, or replaced that too.
    await library.sync()
    if (fknCopy(library.view(), contentId)?.locator !== old.locator || isLinked(library.view(), contentId, fileId)) {
      await library.commit(also)
      return drop(library, backend, content, replica)
    }
    const { backendId, ...v } = replica
    await library.commit([{ e: 'content', id: contentId, g: 'replica', k: backendId, v: { ...v, key } }, ...leaveCopy(content, old), ...also])
  }
  // Not left to the next pass, which may be days away: until then the link would still open. But when another device has
  // taken the last other copy meanwhile, the file needs this one.
  await library.sync()
  if (library.status() === 'ready' && !isTaken(library.view(), old)) await backend.remove(old).catch(() => {})
}

/**
 * Ends a file's share link. While another live link still names the content (another shared file of the same bytes, or
 * a folder or album link that is not ending), only the link ends and the copy keeps its key. Otherwise see `rekey`.
 */
export const stopSharing = async (parts: Parts, fileId: Id): Promise<void> => {
  const { library } = parts
  // Another device may have made or ended a link to it.
  await library.sync()
  const view = library.view()
  const node = view.nodes.get(fileId)
  if (!node || !isFile(node) || node.sharedAt === null) return
  const contentId = linkedOf(node)
  const copy = fknCopy(view, contentId)
  if (copy && !isLinked(view, contentId, fileId)) return rekey(parts, contentId, fileId)
  await library.commit([{ e: 'file', id: fileId, g: 'share', v: null }])
  // The other link can have ended on another device at the same moment, which then left the copy to this one.
  await library.sync()
  if (copy && isDue(library.view(), [contentId, copy.locator])) await rekey(parts, contentId)
}
