import type { Place, Stored } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id, LibraryView, Media, Replica } from '../domain/types'
import type { UploadJob } from './job'

import { tagOf } from '../backends/place'
import { isPack } from '../domain/photos'
import { childrenOf, isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { isLeaving } from './policy'

/** A file the person picked or dropped. `path` names the folders under the target that hold it, outermost first. */
export type Picked = { file: File, handle?: FileSystemFileHandle, path: string[] }

export type Planned = { job: UploadJob, file: File, handle?: FileSystemFileHandle }

const IGNORED = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

const MAX_MIME = 255

/** The folders `picked` needs under `parentId` (an existing live folder of the same name is reused) and one job per file. */
export const planAdd = (
  view: LibraryView,
  picked: readonly Picked[],
  parentId: Id | null,
  context: { owner: string, now: number, newId: () => Id },
): { drafts: Draft[], planned: Planned[] } => {
  const drafts: Draft[] = []
  const made = new Map<string, Id>()
  const folderFor = (path: readonly string[]): Id | null => {
    let parent = parentId
    for (const name of path) {
      const key = `${parent ?? ''}/${name}`
      let id = made.get(key) ?? childrenOf(view, parent)
        .find(node => !isFile(node) && node.name === name && !isTrashed(view, node.id))?.id
      if (id === undefined) {
        id = context.newId()
        drafts.push(
          { e: 'folder', id, g: 'born', v: context.now },
          { e: 'folder', id, g: 'name', v: name },
          { e: 'folder', id, g: 'parent', v: parent },
        )
      }
      made.set(key, id)
      parent = id
    }
    return parent
  }
  const planned = picked
    .filter(pick => !IGNORED.has(pick.file.name.toLowerCase()))
    .map((pick): Planned => {
      const { file } = pick
      const job: UploadJob = {
        id: context.newId(),
        owner: context.owner,
        nodeId: context.newId(),
        contentId: context.newId(),
        parentId: folderFor(pick.path),
        name: file.name,
        size: file.size,
        mime: file.type && file.type.length <= MAX_MIME ? file.type : 'application/octet-stream',
        modifiedAt: file.lastModified,
        addedAt: context.now,
        phase: 'queued',
        loaded: 0,
        attempts: 0,
        error: null,
        stored: null,
      }
      return pick.handle ? { job, file, handle: pick.handle } : { job, file }
    })
  return { drafts, planned }
}

export type Committable = UploadJob & { stored: Stored }

const liveFolder = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  return node !== undefined && !isFile(node) && !isTrashed(view, id)
}

/** Where a job's file lands on storage that keeps readable names: under its folder, or the root when that is gone. */
export const placeOfJob = (view: LibraryView, job: UploadJob): Place => {
  const folders = job.parentId !== null && liveFolder(view, job.parentId) ? pathOf(view, job.parentId).map(node => node.name) : []
  return { path: [...folders, job.name].join('/'), tag: tagOf(job.id) }
}

const folderOf = (view: LibraryView, job: UploadJob) =>
  (job.parentId !== null && liveFolder(view, job.parentId) ? job.parentId : null)

const fileDrafts = (job: UploadJob, view: LibraryView, contentId: Id): Draft[] => [
  { e: 'file', id: job.nodeId, g: 'born', v: job.addedAt },
  { e: 'file', id: job.nodeId, g: 'name', v: job.name },
  { e: 'file', id: job.nodeId, g: 'parent', v: folderOf(view, job) },
  { e: 'file', id: job.nodeId, g: 'body', v: { contentId, modifiedAt: job.modifiedAt } },
]

/** What the upload learned about its file. Either may be missing. */
export type Facts = { sha256: string | null, media: Media | null }

/** The batch that makes an uploaded file visible. Its ids were fixed at add, so committing it again changes nothing. */
export const creation = (job: Committable, view: LibraryView, facts: Facts = { sha256: null, media: null }): Draft[] => {
  const { backendId, ...replica } = job.stored.replica
  const blob = { size: job.size, mime: job.mime, key: job.stored.key, ...(facts.sha256 ? { sha256: facts.sha256 } : {}) }
  return [
    { e: 'content', id: job.contentId, g: 'blob', v: blob },
    { e: 'content', id: job.contentId, g: 'replica', k: backendId, v: replica },
    ...(facts.media ? [{ e: 'content', id: job.contentId, g: 'media', v: facts.media } as Draft] : []),
    ...fileDrafts(job, view, job.contentId),
  ]
}

/** Whether some content could hold the same bytes as a file of `size`, so its hash is worth waiting for before storing. */
export const mayRepeat = (view: LibraryView, size: number): boolean =>
  [...view.contents.values()].some(content => !isPack(content) && content.size === size && content.sha256 !== undefined)

/**
 * The stored content with the same bytes, if any, and never one that is leaving: its copies may be gone, though a file
 * uses it, even that of this job. `duplicate` when an untrashed file of the same name in the job's folder already
 * references it, so the upload adds nothing.
 */
export const repeatOf = (view: LibraryView, job: UploadJob, sha256: string): { contentId: Id, duplicate: boolean } | null => {
  // A copy in a folder on one device cannot be read from another, so it alone does not stand in for an upload.
  const reachable = (replica: Replica) => replica.backendId === FKN_BACKEND || view.backends.get(replica.backendId)?.kind !== 'local'
  const same = [...view.contents.values()]
    .filter(content => !isPack(content) && content.size === job.size && content.sha256 === sha256 && !isLeaving(content) && content.replicas.some(reachable))
    .map(content => content.id)
    .sort()
  if (same.length === 0) return null
  const existing = childrenOf(view, folderOf(view, job))
    .find(node => isFile(node) && node.name === job.name && same.includes(node.contentId) && node.trashedAt === null)
  return existing && isFile(existing) ? { contentId: existing.contentId, duplicate: true } : { contentId: same[0] as Id, duplicate: false }
}

/** The batch that makes the job's file over a content already stored. */
export const linking = (job: UploadJob, view: LibraryView, contentId: Id): Draft[] => fileDrafts(job, view, contentId)
