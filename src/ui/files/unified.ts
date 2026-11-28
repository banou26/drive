import type { CrawledFile, CrawlState } from '../../domain/crawl'
import type { ProviderInfo } from '../../domain/providers'
import type { Id, LibraryView, Node } from '../../domain/types'
import type { Row, Sort } from './listing'

import { crawledFileId, crawledFolderId, filterCrawledEntries } from '../../domain/crawl'
import { allProviders, contentProviders, providerInfoOf } from '../../domain/providers'
import { isTrashed, pathOf } from '../../domain/tree'
import { isFile } from '../../domain/types'
import {
  compareRows, folderRows, locationOf, RECENT_LIMIT, recentRows, searchRows, starredRows,
} from './listing'

export type UnifiedLocation = { folderId: Id | null, crawledPath: string | null, providerFilter: string | null }

const folderNode = (id: Id, name: string, modified: number): Node =>
  ({ id, parentId: null, name, createdAt: modified, starred: false, trashedAt: null, sharedAt: null })

const fileNode = (id: Id, name: string, modified: number): Node =>
  ({ id, parentId: null, name, createdAt: modified, starred: false, trashedAt: null, sharedAt: null, contentId: id, modifiedAt: modified })

const filteredCache = new WeakMap<LibraryView, WeakMap<CrawlState, ReadonlyMap<Id, readonly CrawledFile[]>>>()
const driveFoldersCache = new WeakMap<LibraryView, ReadonlyMap<string, ReadonlySet<Id>>>()
const crawledDirsCache = new WeakMap<LibraryView, WeakMap<CrawlState, ReadonlyMap<Id, ReadonlySet<string>>>>()

const filteredCrawlOf = (view: LibraryView, crawl: CrawlState): ReadonlyMap<Id, readonly CrawledFile[]> => {
  let byCrawl = filteredCache.get(view)
  if (!byCrawl) {
    byCrawl = new WeakMap()
    filteredCache.set(view, byCrawl)
  }
  const cached = byCrawl.get(crawl)
  if (cached) return cached
  const map = new Map<Id, readonly CrawledFile[]>()
  for (const [id, backendCrawl] of crawl.byBackend) {
    const entry = view.backends.get(id)
    if (entry) map.set(id, filterCrawledEntries(entry, view, backendCrawl.entries))
  }
  byCrawl.set(crawl, map)
  return map
}

const driveFoldersByProvider = (view: LibraryView): ReadonlyMap<string, ReadonlySet<Id>> => {
  const cached = driveFoldersCache.get(view)
  if (cached) return cached
  const byProvider = new Map<string, Set<Id>>()
  for (const node of view.nodes.values()) {
    if (!isFile(node) || isTrashed(view, node.id)) continue
    const content = view.contents.get(node.contentId)
    if (!content || content.replicas.length === 0) continue
    const ancestors = pathOf(view, node.id).filter(each => !isFile(each)).map(each => each.id)
    if (ancestors.length === 0) continue
    for (const replica of content.replicas) {
      let folders = byProvider.get(replica.backendId)
      if (!folders) {
        folders = new Set()
        byProvider.set(replica.backendId, folders)
      }
      for (const id of ancestors) folders.add(id)
    }
  }
  driveFoldersCache.set(view, byProvider)
  return byProvider
}

const crawledDirsByProvider = (view: LibraryView, crawl: CrawlState): ReadonlyMap<Id, ReadonlySet<string>> => {
  let byCrawl = crawledDirsCache.get(view)
  if (!byCrawl) {
    byCrawl = new WeakMap()
    crawledDirsCache.set(view, byCrawl)
  }
  const cached = byCrawl.get(crawl)
  if (cached) return cached
  const byProvider = new Map<Id, Set<string>>()
  for (const [id, entries] of filteredCrawlOf(view, crawl)) {
    const dirs = new Set<string>()
    for (const item of entries) {
      let at = item.path.indexOf('/')
      while (at >= 0) {
        dirs.add(item.path.slice(0, at))
        at = item.path.indexOf('/', at + 1)
      }
    }
    byProvider.set(id, dirs)
  }
  byCrawl.set(crawl, byProvider)
  return byProvider
}

const fileMatchesProvider = (view: LibraryView, node: Node, providerFilter: string | null): boolean => {
  if (!providerFilter) return true
  if (!isFile(node)) return false
  const content = view.contents.get(node.contentId)
  return content?.replicas.some(replica => replica.backendId === providerFilter) ?? false
}

const folderMatchesProvider = (
  view: LibraryView,
  crawl: CrawlState,
  folderId: Id,
  segments: readonly string[],
  providerFilter: string,
): boolean =>
  (driveFoldersByProvider(view).get(providerFilter)?.has(folderId) ?? false)
  || (crawledDirsByProvider(view, crawl).get(providerFilter)?.has(segments.join('/')) ?? false)

const enrichDriveRow = (view: LibraryView, row: Row): Row => {
  if (row.crawled || !isFile(row.node)) return row
  const providers = contentProviders(view, view.contents.get(row.node.contentId))
  return providers.length > 0 ? { ...row, providers } : row
}

const crawledLocation = (providerName: string, path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? providerName : `${providerName} / ${path.slice(0, slash).split('/').join(' / ')}`
}

const matchingCrawledRows = (
  view: LibraryView,
  crawl: CrawlState,
  providerFilter: string | null,
  predicate: (name: string) => boolean,
): Row[] => {
  const rows: Row[] = []
  const filtered = filteredCrawlOf(view, crawl)
  for (const provider of allProviders(view)) {
    if (providerFilter && provider.id !== providerFilter) continue
    const entries = filtered.get(provider.id)
    if (!entries) continue
    for (const item of entries) {
      const name = item.path.split('/').at(-1) ?? item.path
      if (!predicate(name)) continue
      rows.push({
        node: fileNode(crawledFileId(provider.id, item.path), name, item.modified),
        date: item.modified,
        size: item.size,
        providers: [provider],
        crawled: {
          backendId: provider.id,
          path: item.path,
          folder: false,
          location: crawledLocation(provider.name, item.path),
        },
      })
    }
  }
  return rows
}

/**
 * Combined listing for `/files`, `/files/:folderId`, or `/files?path=...`, merging Drive-indexed folders/files with
 * separately crawled third-party files while omitting already-adopted paths to avoid duplicates.
 */
export const unifiedFolderRows = (
  view: LibraryView,
  crawl: CrawlState,
  folderId: Id | null,
  crawledPath: string | null,
  sort: Sort,
  providerFilter: string | null,
): readonly Row[] => {
  const activeSegments = crawledPath !== null
    ? crawledPath.split('/').filter(Boolean)
    : folderId !== null ? pathOf(view, folderId).map(node => node.name) : []
  const driveRows: Row[] = []
  const driveFolderByName = new Map<string, Row>()

  if (crawledPath === null) {
    for (const row of folderRows(view, folderId, sort)) {
      if (isFile(row.node)) {
        if (fileMatchesProvider(view, row.node, providerFilter)) driveRows.push(enrichDriveRow(view, row))
      } else {
        const segments = [...activeSegments, row.node.name]
        if (!providerFilter || folderMatchesProvider(view, crawl, row.node.id, segments, providerFilter)) {
          const enriched = { ...row }
          driveRows.push(enriched)
          driveFolderByName.set(row.node.name, enriched)
        }
      }
    }
  }

  const prefix = activeSegments.length > 0 ? `${activeSegments.join('/')}/` : ''
  const virtualDirs = new Map<string, {
    path: string
    backendId: Id
    modified: number
    providers: Map<string, ProviderInfo>
  }>()
  const directCrawled: Row[] = []

  const filtered = filteredCrawlOf(view, crawl)
  for (const provider of allProviders(view)) {
    if (providerFilter && provider.id !== providerFilter) continue
    const entries = filtered.get(provider.id)
    if (!entries) continue
    for (const item of entries) {
      if (prefix && !item.path.startsWith(prefix)) continue
      const rest = prefix ? item.path.slice(prefix.length) : item.path
      if (!rest) continue
      const slash = rest.indexOf('/')
      if (slash < 0) {
        directCrawled.push({
          node: fileNode(crawledFileId(provider.id, item.path), rest, item.modified),
          date: item.modified,
          size: item.size,
          providers: [provider],
          crawled: {
            backendId: provider.id,
            path: item.path,
            folder: false,
            location: crawledLocation(provider.name, item.path),
          },
        })
        continue
      }
      const dirName = rest.slice(0, slash)
      const driveFolder = driveFolderByName.get(dirName)
      if (driveFolder) {
        const current = driveFolder.providers ?? []
        if (!current.some(each => each.id === provider.id)) driveFolder.providers = [...current, provider]
        continue
      }
      const dirPath = prefix ? `${prefix}${dirName}` : dirName
      const existing = virtualDirs.get(dirName)
      if (existing) {
        existing.modified = Math.max(existing.modified, item.modified)
        existing.providers.set(provider.id, provider)
      } else {
        virtualDirs.set(dirName, {
          path: dirPath,
          backendId: provider.id,
          modified: item.modified,
          providers: new Map([[provider.id, provider]]),
        })
      }
    }
  }

  const virtualFolderRows: Row[] = [...virtualDirs.values()].map(dir => ({
    node: folderNode(crawledFolderId(dir.path), dir.path.split('/').at(-1) ?? dir.path, dir.modified),
    date: dir.modified,
    size: null,
    providers: [...dir.providers.values()],
    crawled: { backendId: dir.backendId, path: dir.path, folder: true },
  }))

  return [...driveRows, ...virtualFolderRows, ...directCrawled].sort(compareRows(sort))
}

export const unifiedSearchRows = (
  view: LibraryView,
  crawl: CrawlState,
  query: string,
  sort: Sort,
  providerFilter: string | null,
): readonly Row[] => {
  const wanted = query.trim().toLowerCase()
  const drive = searchRows(view, query, sort)
    .filter(row => {
      if (!providerFilter) return true
      if (isFile(row.node)) return fileMatchesProvider(view, row.node, providerFilter)
      return folderMatchesProvider(view, crawl, row.node.id, pathOf(view, row.node.id).map(node => node.name), providerFilter)
    })
    .map(row => enrichDriveRow(view, row))
  const crawled = matchingCrawledRows(view, crawl, providerFilter, name => name.toLowerCase().includes(wanted))
  return [...drive, ...crawled].sort(compareRows(sort))
}

export const unifiedRecentRows = (
  view: LibraryView,
  crawl: CrawlState,
  sort: Sort,
  providerFilter: string | null,
): readonly Row[] => {
  const drive = recentRows(view, { key: 'date', dir: 'desc' })
    .filter(row => fileMatchesProvider(view, row.node, providerFilter))
    .map(row => enrichDriveRow(view, row))
  const crawled = matchingCrawledRows(view, crawl, providerFilter, () => true)
  const newest = [...drive, ...crawled]
    .sort((a, b) => b.date - a.date || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0))
    .slice(0, RECENT_LIMIT)
  return newest.sort(compareRows(sort))
}

export const unifiedStarredRows = (
  view: LibraryView,
  crawl: CrawlState,
  sort: Sort,
  providerFilter: string | null,
): readonly Row[] =>
  starredRows(view, sort)
    .filter(row => {
      if (!providerFilter) return true
      if (isFile(row.node)) return fileMatchesProvider(view, row.node, providerFilter)
      return folderMatchesProvider(view, crawl, row.node.id, pathOf(view, row.node.id).map(node => node.name), providerFilter)
    })
    .map(row => enrichDriveRow(view, row))

export const unifiedRows = (
  view: LibraryView,
  crawl: CrawlState,
  mode: 'all' | 'starred' | 'recent' | 'search',
  folderId: Id | null,
  crawledPath: string | null,
  query: string,
  sort: Sort,
  providerFilter: string | null,
): readonly Row[] => {
  if (mode === 'search') return unifiedSearchRows(view, crawl, query, sort, providerFilter)
  if (mode === 'starred') return unifiedStarredRows(view, crawl, sort, providerFilter)
  if (mode === 'recent') return unifiedRecentRows(view, crawl, sort, providerFilter)
  return unifiedFolderRows(view, crawl, folderId, crawledPath, sort, providerFilter)
}

export const unifiedLocationOf = (view: LibraryView, row: Row): string =>
  (row.crawled
    ? row.crawled.location ?? providerInfoOf(view, row.crawled.backendId)?.name ?? ''
    : locationOf(view, row.node.id))
