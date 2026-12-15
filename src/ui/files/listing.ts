import type { ProviderInfo } from '../../domain/providers'
import type { Id, LibraryView, Node, Share } from '../../domain/types'

import { childrenOf, pathOf, trashRoots } from '../../domain/tree'
import { isFile } from '../../domain/types'

export type SortKey = 'name' | 'date' | 'size'

export type Sort = { key: SortKey, dir: 'asc' | 'desc' }

export type CrawledRow = { backendId: Id, path: string, folder: boolean, location?: string }

/**
 * One listed node. `date` is a file's modification, a folder's creation, or for the trash when it was deleted.
 * A folder or album link is listed as a folder named after it, with `link` set.
 */
export type Row = {
  node: Node
  date: number
  size: number | null
  link?: Share
  media?: 'image' | 'video'
  providers?: readonly ProviderInfo[]
  crawled?: CrawledRow
}

export const RECENT_LIMIT = 100

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const byName = (a: Row, b: Row) =>
  collator.compare(a.node.name, b.node.name) || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0)

const keyOf = (sort: Sort, a: Row, b: Row) => {
  if (sort.key === 'name') return collator.compare(a.node.name, b.node.name)
  if (sort.key === 'date') return a.date - b.date
  return (a.size ?? 0) - (b.size ?? 0)
}

/** Folders first, then the sort key in its direction, ties by name and then id. */
export const compareRows = (sort: Sort) => (a: Row, b: Row): number => {
  const folder = Number(isFile(a.node)) - Number(isFile(b.node))
  if (folder !== 0) return folder
  return keyOf(sort, a, b) * (sort.dir === 'asc' ? 1 : -1) || byName(a, b)
}

const rowOf = (view: LibraryView, node: Node, date?: number): Row => {
  const content = isFile(node) ? view.contents.get(node.contentId) : undefined
  return {
    node,
    date: date ?? (isFile(node) ? node.modifiedAt : node.createdAt),
    size: content?.size ?? null,
    media: content?.media?.kind,
  }
}

const memo = new WeakMap<LibraryView, Map<string, unknown>>()

const cached = <T>(view: LibraryView, key: string, build: () => T): T => {
  let entries = memo.get(view)
  if (!entries) {
    entries = new Map()
    memo.set(view, entries)
  }
  if (!entries.has(key)) entries.set(key, build())
  return entries.get(key) as T
}

/** Every node outside the trash: reachable from the root through nodes that are not trashed. */
export const liveNodes = (view: LibraryView): readonly Node[] =>
  cached(view, 'live', () => {
    const found: Node[] = []
    const queue: Array<Id | null> = [null]
    for (let index = 0; index < queue.length; index++) {
      for (const child of childrenOf(view, queue[index] ?? null)) {
        if (child.trashedAt !== null) continue
        found.push(child)
        if (!isFile(child)) queue.push(child.id)
      }
    }
    return found
  })

export const liveIds = (view: LibraryView): ReadonlySet<Id> =>
  cached(view, 'live-ids', () => new Set(liveNodes(view).map(node => node.id)))

export const isLiveFolder = (view: LibraryView, id: Id): boolean => {
  const node = view.nodes.get(id)
  return node !== undefined && !isFile(node) && liveIds(view).has(id)
}

const sorted = (view: LibraryView, nodes: readonly Node[], sort: Sort) =>
  nodes.map(node => rowOf(view, node)).sort(compareRows(sort))

const sortKey = (sort: Sort) => `${sort.key}:${sort.dir}`

export const folderRows = (view: LibraryView, parentId: Id | null, sort: Sort): readonly Row[] =>
  cached(view, `folder:${parentId ?? ''}:${sortKey(sort)}`, () =>
    sorted(view, childrenOf(view, parentId).filter(node => node.trashedAt === null), sort))

export const starredRows = (view: LibraryView, sort: Sort): readonly Row[] =>
  cached(view, `starred:${sortKey(sort)}`, () => sorted(view, liveNodes(view).filter(node => node.starred), sort))

/** The most recently modified live files, at most `RECENT_LIMIT`, in the order asked. */
export const recentRows = (view: LibraryView, sort: Sort): readonly Row[] =>
  cached(view, `recent:${sortKey(sort)}`, () => {
    const newest = sorted(view, liveNodes(view).filter(isFile), { key: 'date', dir: 'desc' }).slice(0, RECENT_LIMIT)
    return newest.sort(compareRows(sort))
  })

/** Live nodes whose name holds `query`, ignoring case. */
export const searchRows = (view: LibraryView, query: string, sort: Sort): readonly Row[] => {
  const wanted = query.trim().toLowerCase()
  return cached(view, `search:${sortKey(sort)}:${wanted}`, () =>
    sorted(view, liveNodes(view).filter(node => node.name.toLowerCase().includes(wanted)), sort))
}

const linkRow = (link: Share): Row => ({
  node: { id: link.id, parentId: null, name: link.name, createdAt: link.madeAt, starred: false, trashedAt: null, sharedAt: link.madeAt },
  date: link.madeAt,
  size: null,
  link,
})

/** Folder and album links, then live files with a share link, each dated by when its link was made. */
export const sharedRows = (view: LibraryView, sort: Sort): readonly Row[] =>
  cached(view, `shared:${sortKey(sort)}`, () => [
    ...[...view.shares.values()].map(linkRow),
    ...liveNodes(view).flatMap(node => (isFile(node) && node.sharedAt !== null ? [rowOf(view, node, node.sharedAt)] : [])),
  ].sort(compareRows(sort)))

export const trashRows = (view: LibraryView, sort: Sort): readonly Row[] =>
  cached(view, `trash:${sortKey(sort)}`, () =>
    trashRoots(view).map(node => rowOf(view, node, node.trashedAt ?? 0)).sort(compareRows(sort)))

/** The folders holding a node, from the root, as one line. */
export const locationOf = (view: LibraryView, id: Id): string =>
  ['Files', ...pathOf(view, id).slice(0, -1).map(node => node.name)].join(' / ')

export type Usage = { files: number, size: number, trash: number }

/** Live files and the size of their contents, and the size of contents only the trash holds, each content once. */
export const usageOf = (view: LibraryView): Usage =>
  cached(view, 'usage', () => {
    const live = liveIds(view)
    const kept = new Set<Id>()
    const binned = new Set<Id>()
    let files = 0
    for (const node of view.nodes.values()) {
      if (!isFile(node)) continue
      if (live.has(node.id)) {
        files++
        kept.add(node.contentId)
      } else {
        binned.add(node.contentId)
      }
    }
    const sum = (ids: Iterable<Id>) => [...ids].reduce((total, id) => total + (view.contents.get(id)?.size ?? 0), 0)
    return { files, size: sum(kept), trash: sum([...binned].filter(id => !kept.has(id))) }
  })
