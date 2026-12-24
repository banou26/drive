import type { Step } from '../domain/folder-agreed'
import type { Draft } from '../domain/ops'
import type { FileNode, Id, LibraryView } from '../domain/types'

import { tagOf } from '../backends/place'
import { nameOf } from '../domain/folder-names'
import { changedId } from '../domain/share-manifest'
import { isFile } from '../domain/types'
import { newFile, newFolder } from './plan'
import { isAdded, leave } from './policy'

/** Bytes of the folder as Drive has them: their content, and the drafts that make it, none for one that was there already. */
export type Held = { contentId: Id, drafts: Draft[] }

/** What Drive calls the file or folder at `path`. */
export const driveName = (path: string) => nameOf(path).normalize('NFC')

/** The id for what comes after `contentId` in a file. None may come twice, since one that was deleted for good stays so. */
export const nextId = (contentId: Id, newId: () => Id, isUsed: (id: Id) => boolean): Id => {
  const id = changedId(contentId, tagOf(newId()))
  return isUsed(id) ? nextId(contentId, newId, isUsed) : id
}

/** Where a person has switched off the copy of a file. That goes on when its bytes change. */
export const switchedOff = (view: LibraryView, contentId: Id): string[] =>
  (view.contents.get(contentId)?.omitted ?? []).filter(key => isAdded(view, key))

/**
 * What it was before leaves, but its link goes on opening that. Where an older version takes its place, as in a folder that
 * a person brought back from a backup, it goes to the trash instead, as the file `id`.
 */
const replaced = (view: LibraryView, file: FileNode, { contentId, drafts }: Held, modifiedAt: number, id: Id, now: number): Draft[] => {
  const { name, parentId, sharedAt, sharedPlaces, linkCopy, contentId: old } = file
  const copy = { at: sharedAt ?? 0, copy: old, ...(sharedPlaces ? { places: sharedPlaces } : {}) }
  const isThere = view.contents.has(old)
  return [
    ...drafts,
    ...switchedOff(view, old).map((k): Draft => ({ e: 'content', id: contentId, g: 'omit', k, v: true })),
    { e: 'file', id: file.id, g: 'body', v: { contentId, modifiedAt } },
    ...(sharedAt === null || linkCopy ? [] : [{ e: 'file', id: file.id, g: 'share', v: copy } as const]),
    ...(isThere ? [leave(old)] : []),
    ...(isThere && modifiedAt < file.modifiedAt
      ? [...newFile({ id, contentId: old, name, parentId, modifiedAt: file.modifiedAt, addedAt: now }), { e: 'file', id, g: 'trash', v: now } as const]
      : []),
  ]
}

const entity = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  return node && (isFile(node) ? 'file' : 'folder')
}

const each = (view: LibraryView, ids: readonly Id[], draft: (e: 'file' | 'folder', id: Id) => Draft[]) =>
  ids.flatMap(id => {
    const e = entity(view, id)
    return e ? draft(e, id) : []
  })

/** What `ids` are called and where they are from now on. A name that a disk does not take stays as it is when only the folder changed. */
const renamed = (view: LibraryView, ids: readonly Id[], { was, path, into }: { was: string, path: string, into?: Id | null }) =>
  each(view, ids, (e, id) => [
    ...(nameOf(was) === nameOf(path) ? [] : [{ e, id, g: 'name', v: driveName(path) } as const]),
    ...(into === undefined ? [] : [{ e, id, g: 'parent', v: into } as const]),
  ])

const trashed = (view: LibraryView, ids: readonly Id[], now: number) => each(view, ids, (e, id) => [{ e, id, g: 'trash', v: now }])

/** What Drive commits for a step, nothing for one in the folder. `id` is that of a new file or folder. */
export const draftsOf = (view: LibraryView, step: Step, { now, id, held }: { now: number, id: Id, held?: Held }): Draft[] => {
  switch (step.do) {
    case 'take': {
      const { path, into, seen } = step
      return held ? [...held.drafts, ...newFile({ id, contentId: held.contentId, name: driveName(path), parentId: into, modifiedAt: seen.modified, addedAt: now })] : []
    }
    case 'replace': {
      const file = view.nodes.get(step.row.node)
      return held && file && isFile(file) ? replaced(view, file, held, step.seen.modified, id, now) : []
    }
    case 'make': return newFolder(id, driveName(step.path), step.into, now)
    case 'rename': return renamed(view, [step.row.node], { ...step, path: step.row.path })
    case 'renameDir': return renamed(view, step.nodes, step)
    case 'trash': return trashed(view, [step.row.node], now)
    case 'trashDir': return trashed(view, step.nodes, now)
    case 'join': return trashed(view, [step.leaves], now)
    default: return []
  }
}
