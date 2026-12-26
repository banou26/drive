import type { Place, Stored } from '../backends/port'
import type { CrawledFile } from '../domain/crawl'
import type { Draft } from '../domain/ops'
import type { BackendEntry, Content, Id, LibraryView, Media, Replica } from '../domain/types'
import type { JobOrigin, UploadJob } from './job'

import { tagOf } from '../backends/place'
import { derivedKey, newKey } from '../crypto/dkc1'
import { isBetween } from '../domain/check'
import { crawlPathOf, onlyReadable } from '../domain/crawl'
import { isPack, photoInDrive } from '../domain/photos'
import { changedId } from '../domain/share-manifest'
import { childrenOf, isTrashed, pathOf } from '../domain/tree'
import { FKN_BACKEND, isFile, PACK_MIME } from '../domain/types'
import { hasCopy, isHere, isLeaving, lastingMarks, leave } from './policy'

/** A file the person picked or dropped. `path` names the folders under the target that hold it, outermost first. */
export type Picked = { file: File, handle?: FileSystemFileHandle, path: string[] }

/** A file of another service to import. `name` is one Drive accepts as it is, `zone` as in `Media`, `path` as in `Picked`. */
export type Remote = {
  origin: JobOrigin
  name: string
  size: number
  modifiedAt: number
  zone?: number
  starred?: true
  album?: Id
  path: string[]
}

export type Planned = { job: UploadJob, file?: File, handle?: FileSystemFileHandle }

const IGNORED = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

const MAX_MIME = 255

/** The type a file is stored as. Another app can hand over anything, also what marks Drive's own packs of small pictures. */
export const mimeOf = ({ type }: { type?: unknown }): string =>
  (typeof type === 'string' && type !== '' && type.length <= MAX_MIME && type !== PACK_MIME ? type : 'application/octet-stream')

// The library refuses a whole commit over a zone outside these, see `isMedia`.
const isZone = (zone: unknown) => Number.isInteger(zone) && isBetween(-840, 840)(zone)

export const newFolder = (id: Id, name: string, parent: Id | null, born: number): Draft[] => [
  { e: 'folder', id, g: 'born', v: born },
  { e: 'folder', id, g: 'name', v: name },
  { e: 'folder', id, g: 'parent', v: parent },
]

/** Finds folders by their names under `parentId`, a live one each, and gives those that are missing an id. `drafts` makes them. */
export const foldersUnder = (view: LibraryView, parentId: Id | null, context: { now: number, newId: () => Id }) => {
  const drafts: Draft[] = []
  const made = new Map<string, Id>()
  return {
    drafts,
    at: (path: readonly string[]): Id | null => {
      let parent = parentId
      for (const name of path) {
        const key = `${parent ?? ''}/${name}`
        let id = made.get(key) ?? childrenOf(view, parent)
          .find(node => !isFile(node) && node.name === name && !isTrashed(view, node.id))?.id
        if (id === undefined) {
          id = context.newId()
          drafts.push(...newFolder(id, name, parent, context.now))
        }
        made.set(key, id)
        parent = id
      }
      return parent
    },
  }
}

/** The folders `picked` needs under `parentId` (an existing live folder of the same name is reused) and one job per file. */
export const planAdd = (
  view: LibraryView,
  picked: readonly (Picked | Remote)[],
  parentId: Id | null,
  context: { owner: string, now: number, newId: () => Id },
): { drafts: Draft[], planned: Planned[] } => {
  const folders = foldersUnder(view, parentId, context)
  const planned = picked
    .filter(pick => 'origin' in pick || !IGNORED.has(pick.file.name.toLowerCase()))
    .map((pick): Planned => {
      const fresh = {
        id: context.newId(),
        owner: context.owner,
        nodeId: context.newId(),
        contentId: context.newId(),
        parentId: folders.at(pick.path),
        addedAt: context.now,
        phase: 'queued' as const,
        loaded: 0,
        attempts: 0,
        error: null,
        stored: null,
      }
      if ('origin' in pick) {
        const { origin, name, size, modifiedAt, zone, starred, album } = pick
        return { job: { ...fresh, origin, name, size, mime: '', modifiedAt, zone: isZone(zone) ? zone : undefined, starred, album } }
      }
      const { file, handle } = pick
      const job = { ...fresh, name: file.name, size: file.size, mime: mimeOf(file), modifiedAt: file.lastModified }
      return handle ? { job, file, handle } : { job, file }
    })
  return { drafts: folders.drafts, planned }
}

export type Committable = UploadJob & { stored: Stored }

export const liveFolder = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  return node !== undefined && !isFile(node) && !isTrashed(view, id)
}

/** Where a job's file lands on storage that keeps readable names: under its folder, or the root when that is gone. */
export const placeOfJob = (view: LibraryView, job: UploadJob): Place => {
  const folders = job.parentId !== null && liveFolder(view, job.parentId) ? pathOf(view, job.parentId).map(node => node.name) : []
  return { path: [...folders, job.name].join('/'), tag: tagOf(job.id) }
}

const folderOf = (view: LibraryView, job: Pick<UploadJob, 'parentId'>) =>
  (job.parentId !== null && liveFolder(view, job.parentId) ? job.parentId : null)

type NewFile = { id: Id, contentId: Id, name: string, parentId: Id | null, modifiedAt: number, addedAt: number }

export const newFile = ({ id, contentId, name, parentId, modifiedAt, addedAt }: NewFile): Draft[] => [
  { e: 'file', id, g: 'born', v: addedAt },
  { e: 'file', id, g: 'name', v: name },
  { e: 'file', id, g: 'parent', v: parentId },
  { e: 'file', id, g: 'body', v: { contentId, modifiedAt } },
]

/** The draft that puts a file in the job's album, none when it has no album, that is gone or the file is in it already. */
export const joining = (job: UploadJob, view: LibraryView, fileId: Id): Draft[] => {
  const album = job.album === undefined ? undefined : view.albums.get(job.album)
  return album && !album.items.has(fileId) ? [{ e: 'album', id: album.id, g: 'item', k: fileId, v: job.addedAt }] : []
}

const fileDrafts = (job: UploadJob, view: LibraryView, contentId: Id): Draft[] => [
  ...newFile({ ...job, id: job.nodeId, contentId, parentId: folderOf(view, job) }),
  ...(job.starred ? [{ e: 'file', id: job.nodeId, g: 'star', v: true } as Draft] : []),
  ...joining(job, view, job.nodeId),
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
 * uses it, even that of this job. `fileId` is an untrashed file of the same name in the job's folder that already
 * references it, so the upload adds none, or for an import the one `photoInDrive` answers.
 */
export const repeatOf = (view: LibraryView, job: Pick<UploadJob, 'name' | 'size' | 'parentId' | 'origin'>, sha256: string): { contentId: Id, fileId: Id | null } | null => {
  // A copy in a folder on one device cannot be read from another, so it alone does not stand in for an upload.
  const reachable = (replica: Replica) => replica.backendId === FKN_BACKEND || view.backends.get(replica.backendId)?.kind !== 'local'
  const same = [...view.contents.values()]
    .filter(content => !isPack(content) && content.size === job.size && content.sha256 === sha256 && !isLeaving(content) && content.replicas.some(reachable))
    .map(content => content.id)
    .sort()
  if (same.length === 0) return null
  const photo = job.origin ? photoInDrive(view, job.name, job.size) : null
  const existing = photo !== null && !isTrashed(view, photo) ? view.nodes.get(photo) : childrenOf(view, folderOf(view, job))
    .find(node => isFile(node) && node.name === job.name && same.includes(node.contentId) && node.trashedAt === null)
  return existing && isFile(existing) ? { contentId: existing.contentId, fileId: existing.id } : { contentId: same[0] as Id, fileId: null }
}

/** A new content whose only copy is on storage a person added: a file as they can read it, unless `copy` says otherwise. */
export const heldAt = (
  id: Id,
  { size, mime, sha256 }: { size: number, mime: string, sha256?: string },
  { backendId, ...copy }: Pick<Replica, 'backendId' | 'locator'> & Partial<Replica>,
  key = newKey(),
): Draft[] => [
  { e: 'content', id, g: 'blob', v: { size, mime, key, ...(sha256 ? { sha256 } : {}) } },
  { e: 'content', id, g: 'replica', k: backendId, v: { encrypted: false, storedSize: size, ...copy } },
]

/** What is said of `content` for another one that follows it: where it has to have no copy, and which goes once others are there. */
export const marksOf = (id: Id, content: Content): Draft[] => lastingMarks(content).map(k => ({ e: 'content', id, g: 'omit', k, v: true }))

/**
 * What a person changed on the storage `entry` in files that Drive has nowhere else: each goes on with what a scan `found`
 * there, as a content of its own, since the bytes of one never change. `known` is the library from before that scan: a
 * copy that came to its place later can be another file than the scan has seen. In a folder on a device only the browser
 * that took the file from it follows that, since the folder of another one can have another file of that name.
 */
export const followed = (
  view: LibraryView, known: LibraryView, entry: BackendEntry, found: readonly CrawledFile[], seed?: string,
): Draft[] => {
  const listed = new Map(found.map(file => [file.path, file]))
  return [...Map.groupBy([...view.nodes.values()].filter(isFile), node => node.contentId)].flatMap(([id, nodes]): Draft[] => {
    const content = view.contents.get(id)
    const only = content && onlyReadable(content)
    const file = only?.backendId === entry.id && hasCopy(known.contents.get(id), only) ? listed.get(crawlPathOf(entry, only.locator)) : undefined
    if (!content || !only || !file || file.size === only.storedSize) return []
    if (entry.kind === 'local' && !isHere(content, entry.id, seed)) return []
    // Each device and tab that sees this change makes the same content of it, or all but one would leave one without a file.
    const changed = changedId(id, tagOf(`${id} ${file.size} ${file.modified}`))
    return [
      ...heldAt(changed, { size: file.size, mime: content.mime }, { backendId: only.backendId, locator: only.locator }, derivedKey(content.key, changed)),
      ...marksOf(changed, content),
      ...nodes.map((node): Draft => ({ e: 'file', id: node.id, g: 'body', v: { contentId: changed, modifiedAt: file.modified } })),
      leave(id),
    ]
  })
}

/** The batch that makes the job's file over a content already stored. */
export const linking = (job: UploadJob, view: LibraryView, contentId: Id): Draft[] => fileDrafts(job, view, contentId)
