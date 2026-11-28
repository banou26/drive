import type { CrawlState } from '../../domain/crawl'
import type { Id, LibraryView } from '../../domain/types'
import type { Row } from '../files/listing'

import { parseCrawledFileId } from '../../domain/crawl'
import { parentOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import { folderRows, liveIds } from '../files/listing'

const isLiveFile = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  return node !== undefined && isFile(node) && liveIds(view).has(id)
}

const isLiveCrawled = (view: LibraryView, crawl: CrawlState | undefined, id: Id) => {
  const parsed = parseCrawledFileId(id)
  if (!parsed || !view.backends.has(parsed.backendId)) return false
  return crawl?.byBackend.get(parsed.backendId)?.entries.some(entry => entry.path === parsed.path) ?? false
}

export const filesOf = (rows: readonly Row[]): Id[] => rows.flatMap(row => (isFile(row.node) ? [row.node.id] : []))

/** The files of the file's own folder, in the list's default order: what a direct link steps through. */
export const folderSequence = (view: LibraryView, id: Id): Id[] =>
  filesOf(folderRows(view, parentOf(view, id), { key: 'name', dir: 'asc' }))

/** The live files the viewer steps through: the opener's, when it holds `id`, else the file's own folder. */
export const sequenceOf = (view: LibraryView, id: Id, opened: readonly Id[] | null, crawl?: CrawlState): Id[] => {
  const live = (opened ?? []).filter(each => isLiveFile(view, each) || isLiveCrawled(view, crawl, each))
  return live.includes(id) ? live : parseCrawledFileId(id) ? [id] : folderSequence(view, id)
}

/** The file `by` steps away from `id`, or `null` past either end. */
export const stepFrom = (ids: readonly Id[], id: Id, by: number): Id | null => {
  const at = ids.indexOf(id)
  return at < 0 ? null : ids[at + by] ?? null
}

/** What takes the place of `id` once it leaves: the next file, else the previous one, else `null`. */
export const afterRemoval = (ids: readonly Id[], id: Id): Id | null => stepFrom(ids, id, 1) ?? stepFrom(ids, id, -1)

let opened: readonly Id[] | null = null

/** Hands the viewer the ordered files of the list it is opened from. */
export const rememberSequence = (ids: readonly Id[]) => {
  opened = ids
}

export const rememberedSequence = (): readonly Id[] | null => opened
