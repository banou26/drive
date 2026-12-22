import type { Health } from '../backends/open'
import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, Id, Replica } from '../domain/types'
import type { Parts } from './purge'

import { openContent } from '../backends/open'
import { bareId, exposure, fknCopy, isPhoto, linkedOf, originalOf } from '../domain/share-manifest'
import { FKN_BACKEND, isFile } from '../domain/types'
import { patching, placePatches } from '../media/place'
import { errorCode, platformError } from '../platform/port'
import { isWantedOn } from './policy'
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

/** A copy that only a link needs: a bare one, or that of a content which nothing else keeps on FKN, under the content's own id. */
export type LinkCopy = { id: Id, locator: string, key: string, replica: Replica, drafts: Draft[] }

/**
 * Stores on FKN what a link to the file `name` hands out, and answers the copy when only the link needs it. That one is
 * in the library once its `drafts` are committed, which must go with the link. `null` when the link hands out the FKN copy
 * the content has, or gets here because the settings ask for one. Rejects when it cannot be told whether the file says
 * where it was taken, so nobody shares a place by accident.
 */
export const copyForLink = async (parts: Parts, content: Content, name: string, places: boolean, health?: Health): Promise<LinkCopy | null> => {
  const isLooked = !places && mayHavePlace(content)
  const has = () => fknCopy(parts.library.view(), content.id) !== null
  if (!isLooked && has()) return null
  const fail = (error: unknown): never => {
    throw platformError(errorCode(error) ?? 'not-found', `The file "${name}" cannot be read now.`)
  }
  const { size, read } = await openContent(parts.backends(), content, undefined, health).catch(fail)
  const bytes = async (at: number, length: number) => new Uint8Array(await new Response(read(at, at + length)).arrayBuffer().catch(fail))
  const patches = isLooked ? await placePatches(bytes, size) : []
  if (!patches || (isLooked && patches.length === 0 && content.media?.place)) throw new Error(`The place could not be removed from "${name}".`)
  const isBare = patches.length > 0
  if (!isBare && has()) return null
  if (!isBare && isWantedOn(parts.library.view(), content, FKN_BACKEND)) {
    await replicate(parts, content, FKN_BACKEND, health)
    return null
  }
  const { replica, key } = await fknOf(parts).put({ size, stream: read(0, size).pipeThrough(patching(patches)) })
  const { backendId, ...v } = replica
  const id = isBare ? bareId(content.id) : content.id
  const blob: Draft = { e: 'content', id, g: 'blob', v: { size, mime: content.mime, key } }
  return { id, locator: replica.locator, key, replica, drafts: [...isBare ? [blob] : [], { e: 'content', id, g: 'replica', k: backendId, v: { ...v, key } }] }
}

/**
 * Makes the link of a file, nothing when it has one that opens. The link opens the content's FKN copy, made first when
 * there is none, even of a file switched off there, or without `places` a bare copy of a photo or video that says where
 * it was taken.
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
  const made = await copyForLink(parts, content, library.view().nodes.get(fileId)?.name ?? '', places, health)
  const discard = async () => {
    if (made) await fknOf(parts).remove(made.replica).catch(() => {})
  }
  try {
    // That can take minutes, and another tab or device may have shared or deleted the file meanwhile.
    await library.sync()
    if (!unshared()) return await discard()
    const has = fknCopy(library.view(), content.id) !== null
    const copy = made?.id === content.id && has ? null : made
    if (!copy && !has) throw new Error('This file cannot be shared.')
    const at = parts.now()
    const isBare = copy !== null && copy.id !== content.id
    const share = isBare ? { at, copy: copy.id } : places && mayHavePlace(content) ? { at, places } : at
    await library.commit([...copy?.drafts ?? [], { e: 'file', id: fileId, g: 'share', v: share }])
    if (!copy) await discard()
  } catch (error) {
    await discard()
    throw error
  }
}

/**
 * Takes the FKN copy of a content out of every link that named it. Since a key cannot be taken back, the copy is stored
 * again under a fresh key of its own, leaving the content's key for every other copy; when FKN is not a target and
 * another copy stays, the FKN copy goes instead. `also` goes in the same commit, and the old copy is removed only once
 * that commit is stored. A bare copy, which only its link uses, is removed first, and then its content.
 */
export const rekey = async (parts: Parts, contentId: Id, also: readonly Draft[] = []): Promise<void> => {
  const { library, backends } = parts
  const view = library.view()
  const content = view.contents.get(contentId)
  const backend = backends().get(FKN_BACKEND)
  const old = content?.replicas.find(replica => replica.backendId === FKN_BACKEND)
  if (!content || !backend || !old) throw platformError('not-found', 'This file has no shared copy.')
  if (originalOf(contentId) !== null) {
    await backend.remove(old)
    return library.commit([{ e: 'content', id: contentId, g: 'dead', v: true }, ...also])
  }
  const lasting = content.omitted?.includes(FKN_BACKEND)
  if (!isWantedOn(view, content, FKN_BACKEND) && await withdraw(parts, FKN_BACKEND, [contentId], { lasting, also }) > 0) {
    // Not left to the next pass, which may be days away: until then the link would still open.
    await backend.remove(old).catch(() => {})
    return
  }
  const source = await backend.open(old, old.key ?? content.key)
  const { replica: { backendId, ...replica }, key } = await backend.put({ size: source.size, stream: source.read(0, source.size) })
  await library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v: { ...replica, key } }, ...also])
  await drop(library, backend, content, old)
}

/**
 * Ends a file's share link. While another live link still names the content (another shared file of the same bytes, or
 * a folder or album link that is not ending), only the link ends and the copy keeps its key. Otherwise see `rekey`.
 */
export const stopSharing = async (parts: Parts, fileId: Id): Promise<void> => {
  const view = parts.library.view()
  const node = view.nodes.get(fileId)
  const content = node && isFile(node) ? view.contents.get(linkedOf(node)) : undefined
  const unshare: Draft = { e: 'file', id: fileId, g: 'share', v: null }
  if (!node || !content || !content.replicas.some(replica => replica.backendId === FKN_BACKEND)) {
    throw platformError('not-found', 'This file has no shared copy.')
  }
  if (node.sharedAt === null) return
  if ([...exposure(view).get(content.id) ?? []].some(id => id !== fileId)) return parts.library.commit([unshare])
  await rekey(parts, content.id, [unshare])
}
