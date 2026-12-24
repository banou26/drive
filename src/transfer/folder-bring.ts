import type { Row, Step } from '../domain/folder-agreed'
import type { Id, LibraryView, Node } from '../domain/types'
import type { MediaTools } from '../media/tools'
import type { Held } from './folder-drafts'
import type { Parts } from './purge'

import { childrenOf, isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { platformError } from '../platform/port'
import { draftsOf, driveName, nextId, switchedOff } from './folder-drafts'
import { liveFolder, mimeOf, repeatOf } from './plan'
import { isLeaving, placeFor, targetsOf } from './policy'
import { drop, tagFor } from './reconcile'

/** The steps for which Drive needs the bytes of a file in the folder. */
export type Bringing = Extract<Step, { do: 'take' | 'replace' }>

type Options = {
  parts: Parts
  media: Pick<MediaTools, 'describe'>
  now: () => number
  newId: () => Id
  deviceZone: () => number
  /** Rejects when FKN storage has no room for a file of this size. */
  room: (size: number) => void
  /** Whether a file of Drive is in the folder already. */
  isHere: (id: Id) => boolean
  signal?: AbortSignal
}

/**
 * Brings `file`, which is what the folder holds for `step`, into Drive: a new file, or the new version of one. Answers what
 * was agreed then, or `null` when Drive went on meanwhile, so that something else is to do now.
 */
export const bring = async (options: Options, step: Bringing, file: File, sha256: string): Promise<Row | null> => {
  const { parts, now, newId, signal } = options
  const { library } = parts
  const path = step.do === 'take' ? step.path : step.row.path
  const contentOf = (view: LibraryView, id: Id): Id | null => {
    const node = view.nodes.get(id)
    return node && isFile(node) && !isTrashed(view, id) ? node.contentId : null
  }
  /** The content that the file has until now, `null` for a new file. */
  const old = step.do === 'replace' ? step.row.content : null
  const wanted = { name: driveName(path), size: file.size, parentId: step.do === 'take' ? step.into : null }
  const isWanted = () => {
    const view = library.view()
    if (library.status() !== 'ready') return false
    if (step.do === 'replace') return contentOf(view, step.row.node) === old
    // The very file that another computer brought is the one that belongs here, unless the folder has one like it already.
    const isLikeIt = (node: Node) => isFile(node) && node.trashedAt === null && node.name === wanted.name && view.contents.get(node.contentId)?.sha256 === sha256
    const alike = childrenOf(view, step.into).filter(isLikeIt)
    return (step.into === null || liveFolder(view, step.into)) && (alike.length === 0 || alike.some(({ id }) => options.isHere(id)))
  }
  if (!isWanted()) return null

  const commit = async (held: Held): Promise<Row> => {
    const id = newId()
    await library.commit(draftsOf(library.view(), step, { now: now(), id, held }))
    return { path, node: step.do === 'take' ? id : step.row.node, content: held.contentId, ...step.seen }
  }

  const same = step.do === 'take' ? repeatOf(library.view(), wanted, sha256) : null
  if (same) {
    const row = await commit({ contentId: same.contentId, drafts: [] })
    // Whoever removes it looks for files that use it after marking it, so one of the two always sees the other.
    await library.sync()
    const content = library.view().contents.get(same.contentId)
    if (library.status() === 'ready' && content && !isLeaving(content)) return row
  }

  const view = library.view()
  const contentId = old === null ? newId() : nextId(old, newId, id => view.contents.has(id) || library.isDeleted(id))
  const off = old === null ? [] : switchedOff(view, old)
  const target = targetsOf(view).find(each => !off.includes(each)) ?? FKN_BACKEND
  const backend = parts.backends().get(target)
  if (!backend) throw platformError('unavailable', 'This storage is not available here.')
  if (target === FKN_BACKEND) options.room(file.size)
  const folders = pathOf(view, step.do === 'take' ? step.into ?? '' : step.row.node).map(node => node.name)
  const place = placeFor(view, target, {
    path: [...folders, ...(step.do === 'take' ? [wanted.name] : [])].join('/'),
    tag: tagFor(parts, `${path} ${sha256}`, target),
  })
  const described = options.media.describe(file, step.seen.modified, options.deviceZone(), signal).catch(() => null)
  const stored = await backend.put(file, { place, signal })
  const media = await described

  // That can have taken an hour. Another computer may have brought the same file meanwhile, or a person deleted it.
  await library.sync()
  const blob = { size: file.size, mime: mimeOf(file), key: stored.key, sha256 }
  if (!isWanted() || signal?.aborted) {
    await drop(library, backend, { id: contentId, ...blob, replicas: [] }, stored.replica)
    return null
  }
  const { backendId, ...replica } = stored.replica
  return commit({ contentId, drafts: [
    { e: 'content', id: contentId, g: 'blob', v: blob },
    { e: 'content', id: contentId, g: 'replica', k: backendId, v: replica },
    ...(media ? [{ e: 'content', id: contentId, g: 'media', v: media } as const] : []),
  ] })
}
