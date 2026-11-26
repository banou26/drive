import type { Place, Stored } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id, LibraryView } from '../domain/types'
import type { UploadJob } from './job'

import { childrenOf, isTrashed, pathOf } from '../domain/tree'
import { isFile } from '../domain/types'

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
  return { path: [...folders, job.name].join('/'), tag: job.nodeId.slice(0, 8) }
}

/** The batch that makes an uploaded file visible. Its ids were fixed at add, so committing it again changes nothing. */
export const creation = (job: Committable, view: LibraryView): Draft[] => {
  const { backendId, ...replica } = job.stored.replica
  const parent = job.parentId !== null && liveFolder(view, job.parentId) ? job.parentId : null
  return [
    { e: 'content', id: job.contentId, g: 'blob', v: { size: job.size, mime: job.mime, key: job.stored.key } },
    { e: 'content', id: job.contentId, g: 'replica', k: backendId, v: replica },
    { e: 'file', id: job.nodeId, g: 'born', v: job.addedAt },
    { e: 'file', id: job.nodeId, g: 'name', v: job.name },
    { e: 'file', id: job.nodeId, g: 'parent', v: parent },
    { e: 'file', id: job.nodeId, g: 'body', v: { contentId: job.contentId, modifiedAt: job.modifiedAt } },
  ]
}
