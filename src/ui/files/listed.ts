import type { Listed } from '../../app/listed'
import type { CrawlState } from '../../domain/crawl'
import type { Id, LibraryView } from '../../domain/types'
import type { Row } from './listing'

import { crawledFolderId, listedFiles, parseCrawledFolderId } from '../../domain/crawl'
import { folderAt, parentOf, pathOf } from '../../domain/tree'
import { listedFolders } from './unified'

/** The files and folders on added storage that `rows` stand for. A folder is one on each storage that has it. */
export const listedOf = (rows: readonly Row[]): Listed[] =>
  rows.flatMap(({ crawled, providers = [] }) => {
    if (!crawled) return []
    const { backendId, path, folder } = crawled
    return (folder ? providers.map(({ id }) => id) : [backendId]).map(each => ({ backendId: each, path, folder }))
  })

/** Those of `rows` that are Drive's own. */
export const ownIds = (rows: readonly Row[]): Id[] => rows.filter(row => !row.crawled).map(row => row.node.id)

/** The folder at `path` that the list shows: the one of Drive, or else that of the storage. `null` is the root. */
export const shownFolder = (view: LibraryView, path: string): Id | null => {
  const own = folderAt(view, path)
  return own === undefined ? crawledFolderId(path) : own
}

/** The folder that a row lies in. */
export const parentOfRow = (view: LibraryView, { node, crawled }: Row): Id | null =>
  (crawled ? shownFolder(view, crawled.path.slice(0, Math.max(0, crawled.path.lastIndexOf('/')))) : parentOf(view, node.id))

/** A folder in the list as a place to move files to. */
export const placeOf = (view: LibraryView, folder: Id | null): { path: string, id?: Id | null } => {
  const path = folder === null ? null : parseCrawledFolderId(folder)
  if (path !== null) return { path }
  return { path: folder === null ? '' : pathOf(view, folder).map(({ name }) => name).join('/'), id: folder }
}

/** The folders on their storage that `rows` can move to there, when all of them lie on the same one. */
export const foldersBeside = (view: LibraryView, crawl: CrawlState, rows: readonly Row[]): ReadonlySet<string> => {
  const [backendId, ...others] = new Set(listedOf(rows).map(item => item.backendId))
  const isAll = backendId !== undefined && others.length === 0 && rows.every(row => row.crawled)
  return (isAll && listedFolders(view, crawl).get(backendId)) || new Set()
}

/** Whether `rows` can be dropped on the folder `target`, and not all of them lie there already. */
export const canMove = (view: LibraryView, crawl: CrawlState, rows: readonly Row[], target: Id | null): boolean => {
  const { path, id } = placeOf(view, target)
  const isInside = ({ crawled }: Row) => crawled?.folder === true && `${path}/`.startsWith(`${crawled.path}/`)
  return rows.some(row => parentOfRow(view, row) !== target) && !rows.some(isInside)
    && (id !== undefined || foldersBeside(view, crawl, rows).has(path))
}

const hasTrash = (view: LibraryView, backendId: Id) => view.backends.get(backendId)?.kind === 'site'

/** The listed files that go when `rows` are deleted, how many of them for good, since their storage has no trash, and what that is called. */
export const deletionOf = (view: LibraryView, crawl: CrawlState, rows: readonly Row[]): { files: Listed[], lost: number, label: string } => {
  const files = listedOf(rows).flatMap(({ backendId, path, folder }) => (folder
    ? (listedFiles(view, crawl).get(backendId) ?? []).filter(file => file.path.startsWith(`${path}/`)).map(file => ({ backendId, path: file.path, folder: false }))
    : [{ backendId, path, folder }]))
  const lost = files.filter(({ backendId }) => !hasTrash(view, backendId)).length
  const isAll = lost === files.length && rows.every(row => row.crawled)
  return { files, lost, label: lost === 0 ? 'Move to trash' : isAll ? 'Delete forever' : 'Delete' }
}
