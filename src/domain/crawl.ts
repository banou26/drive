import type { BackendEntry, FileNode, Id, LibraryView } from './types'

import { isTrashed } from './tree'
import { isFile } from './types'

/** One file discovered outside Drive's own managed object/file set on an external provider. */
export type CrawledFile = { path: string, size: number, modified: number }

/** Separate crawled index snapshot for a single configured external backend. */
export type ProviderCrawl = { backendId: Id, crawledAt: number, entries: readonly CrawledFile[] }

export type CrawlStatus = 'idle' | 'crawling' | 'error'

/** Read-only state of the separate third-party file index across all configured backends. */
export type CrawlState = {
  byBackend: ReadonlyMap<Id, ProviderCrawl>
  status: ReadonlyMap<Id, CrawlStatus>
  errors: ReadonlyMap<Id, string>
}

export const emptyCrawlState = (): CrawlState => ({
  byBackend: new Map(),
  status: new Map(),
  errors: new Map(),
})

export const CRAWL_PREFIX = 'v2/crawl/'

export const crawlPath = (backendId: Id): string => `${CRAWL_PREFIX}${backendId}`

export const parseCrawlPath = (path: string): Id | null => {
  const match = /^v2\/crawl\/([A-Za-z0-9_-]{1,64})$/.exec(path)
  return match?.[1] ?? null
}

export const crawledFileId = (backendId: Id, path: string): Id => `crawl:${backendId}:${path}`

export const parseCrawledFileId = (id: Id): { backendId: Id, path: string } | null => {
  if (!id.startsWith('crawl:')) return null
  const rest = id.slice('crawl:'.length)
  const at = rest.indexOf(':')
  if (at <= 0 || at >= rest.length - 1) return null
  const backendId = rest.slice(0, at)
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(backendId)) return null
  const path = normalizeCrawlPath(rest.slice(at + 1))
  return path === null ? null : { backendId, path }
}

export const crawledFolderId = (path: string): Id => `crawl-dir:${path}`

export const parseCrawledFolderId = (id: Id): string | null =>
  (id.startsWith('crawl-dir:') ? normalizeCrawlPath(id.slice('crawl-dir:'.length)) : null)

const isControl = (char: string) => {
  const code = char.charCodeAt(0)
  return code < 0x20 || (code >= 0x7f && code <= 0x9f)
}

/** Validates and accepts safe relative `/`-separated crawl paths, rejecting traversal and control chars. */
export const normalizeCrawlPath = (raw: string): string | null => {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null
  if (raw.startsWith('/') || raw.endsWith('/') || Array.from(raw).some(isControl)) return null
  const segments = raw.split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return null
  return raw
}

const isDriveInternal = (relative: string, encrypted: boolean): boolean => {
  if (encrypted && (relative === 'objects' || relative.startsWith('objects/'))) return true
  if (relative === '.drive' || relative.startsWith('.drive/')) return true
  return relative.split('/').some(segment => segment.startsWith('.drive-probe-') || segment.startsWith('.drive-copy-'))
}

/**
 * Removes invalid paths, Drive's own internal objects/probes/thumbs, and files already tracked by `view.contents`
 * on `entry.id` so Drive's uploaded index and the third-party crawl index never duplicate each other.
 */
export const filterCrawledEntries = (
  entry: BackendEntry,
  view: LibraryView,
  entries: readonly CrawledFile[],
): CrawledFile[] => {
  const managed = new Set<string>()
  for (const content of view.contents.values()) {
    for (const replica of content.replicas) if (replica.backendId === entry.id) managed.add(replica.locator)
  }
  const folderPrefix = entry.kind === 'site' && entry.folder ? `${entry.folder}/` : null
  const kept: CrawledFile[] = []
  const seen = new Set<string>()
  for (const item of entries) {
    const path = normalizeCrawlPath(item.path)
    if (path === null || seen.has(path)) continue
    seen.add(path)
    if (entry.kind === 'site' && managed.has(`/${path}`)) continue
    const rel = entry.kind === 'site'
      ? (folderPrefix !== null ? (path.startsWith(folderPrefix) ? path.slice(folderPrefix.length) : null) : path)
      : path
    if (rel !== null && (isDriveInternal(rel, entry.encrypted) || managed.has(rel))) continue
    kept.push({ path, size: item.size, modified: item.modified })
  }
  return kept
}

/** Locator where a crawled file on `entry` lives if stored as an unencrypted replica. */
export const crawlLocatorOf = (entry: Pick<BackendEntry, 'kind'> | undefined, path: string): string =>
  (entry?.kind === 'site' ? `/${path}` : path)

/** Finds an existing untrashed Drive file backed by the crawled `path` on `backendId`. */
export const adoptedNodeOf = (view: LibraryView, backendId: Id, path: string): FileNode | null => {
  const locator = crawlLocatorOf(view.backends.get(backendId), path)
  for (const node of view.nodes.values()) {
    if (!isFile(node) || isTrashed(view, node.id)) continue
    const content = view.contents.get(node.contentId)
    if (content?.replicas.some(replica => replica.backendId === backendId && replica.locator === locator)) return node
  }
  return null
}
