import type { BackendEntry, Content, FileNode, Id, LibraryView, Replica } from './types'

import { folded } from './name'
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

/** What Drive writes beside the readable copies of files, told by its name alone, since another account's Drive can be there too. */
const isDriveInternal = (path: string): boolean =>
  /(?:^|\/)objects\/(?:[\w-]+-)?[\da-f]{32}$/.test(path)
  || path.split('/').some(segment => segment === '.drive' || segment.startsWith('.drive-probe-') || segment.startsWith('.drive-copy-'))

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** Where a storage lies: on which service, and in which folder there, with a `/` at its end unless it is the root. */
const rootOf = (entry: BackendEntry): { service: string, folder: string } => {
  if (entry.kind === 'site') return { service: entry.provider, folder: entry.folder && `${entry.folder}/` }
  if (entry.kind === 's3') return { service: `${entry.endpoint}/${entry.bucket}`, folder: entry.prefix && `${entry.prefix}/` }
  if (entry.kind === 'local') return { service: entry.id, folder: '' }
  const { origin, pathname } = new URL(entry.url)
  return { service: origin, folder: decoded(pathname) }
}

/** The folder on its service that a crawl of `entry` begins in. */
const crawledFrom = (entry: BackendEntry) => (entry.kind === 'site' ? '' : rootOf(entry).folder)

/** The folders of all storages on the service of `entry`, its own included. */
const foldersOnService = (entry: BackendEntry, view: LibraryView): ReadonlyMap<Id, string> => {
  const { service } = rootOf(entry)
  const folders = new Map<Id, string>()
  for (const each of [entry, ...view.backends.values()]) {
    const root = rootOf(each)
    if (root.service === service) folders.set(each.id, root.folder)
  }
  return folders
}

/** The path that a copy at `locator` has in the crawl of `entry`. */
export const crawlPathOf = (entry: BackendEntry, locator: string): string => {
  if (entry.kind !== 'site') return locator
  if (locator.startsWith('/')) return locator.slice(1)
  return entry.folder ? `${entry.folder}/${locator}` : locator
}

type Held = {
  paths: ReadonlySet<string>
  /** The same by the size of the copy and the `folded` path. */
  spelled: ReadonlyMap<number, ReadonlyMap<string, string>>
  /** The `folded` paths of the copies, of the storages and of every folder that those lie in. */
  names: ReadonlySet<string>
}

const helds = new WeakMap<LibraryView, WeakMap<BackendEntry, Held>>()

/** What Drive has where `entry` is crawled, on other storages in the same place too. */
const heldAround = (entry: BackendEntry, view: LibraryView): Held => {
  const byEntry = helds.get(view) ?? new WeakMap<BackendEntry, Held>()
  helds.set(view, byEntry)
  const cached = byEntry.get(entry)
  if (cached) return cached
  const folders = foldersOnService(entry, view)
  const from = crawledFrom(entry)
  const paths = new Set<string>()
  const spelled = new Map<number, Map<string, string>>()
  for (const { replicas } of view.contents.values()) {
    for (const { backendId, locator, storedSize } of replicas) {
      const folder = folders.get(backendId)
      if (folder === undefined) continue
      const full = locator.startsWith('/') ? locator.slice(1) : `${folder}${locator}`
      if (!full.startsWith(from)) continue
      const path = full.slice(from.length)
      paths.add(path)
      const alike = spelled.get(storedSize) ?? new Map<string, string>()
      spelled.set(storedSize, alike.set(folded(path), path))
    }
  }
  const names = new Set<string>()
  const storages = [...folders.values()].filter(folder => folder.startsWith(from)).map(folder => folder.slice(from.length, -1))
  for (const path of [...storages, ...paths]) {
    for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) names.add(folded(path.slice(0, end)))
  }
  const held = { paths, spelled, names }
  byEntry.set(entry, held)
  return held
}

/** Whether Drive has a copy at `path` of the crawl of `entry` or in the folder there, or another storage in there. */
export const holdsDrives = (entry: BackendEntry, view: LibraryView, path: string): boolean => heldAround(entry, view).names.has(folded(path))

/**
 * Those of `entries` that are no copies of Drive. Storage that ignores case, or has its own Unicode form of a name, lists a
 * copy under another name than Drive gave it.
 */
const besideDrives = (entry: BackendEntry, view: LibraryView, entries: readonly CrawledFile[]): readonly CrawledFile[] => {
  const { paths, spelled } = heldAround(entry, view)
  let listed: ReadonlySet<string> | null = null
  const isListed = (path: string) => {
    listed ??= new Set(entries.map(file => file.path))
    return listed.has(path)
  }
  return entries.filter(({ path, size }) => {
    const copy = paths.has(path) ? path : spelled.get(size)?.get(folded(path))
    return copy === undefined || (copy !== path && isListed(copy))
  })
}

/** What a crawl of `entry` found, without invalid paths and without what is Drive's own. */
export const filterCrawledEntries = (
  entry: BackendEntry,
  view: LibraryView,
  entries: readonly CrawledFile[],
): readonly CrawledFile[] => {
  const kept = new Map<string, CrawledFile>()
  for (const { path, size, modified } of entries) {
    if (normalizeCrawlPath(path) !== null && !isDriveInternal(path)) kept.set(path, { path, size, modified })
  }
  return besideDrives(entry, view, [...kept.values()])
}

const listings = new WeakMap<LibraryView, WeakMap<CrawlState, ReadonlyMap<Id, readonly CrawledFile[]>>>()

/** What is listed of each storage beside the copies that Drive has there. */
export const listedFiles = (view: LibraryView, crawl: CrawlState): ReadonlyMap<Id, readonly CrawledFile[]> => {
  const byCrawl = listings.get(view) ?? new WeakMap<CrawlState, ReadonlyMap<Id, readonly CrawledFile[]>>()
  listings.set(view, byCrawl)
  const cached = byCrawl.get(crawl)
  if (cached) return cached
  const listed = new Map([...crawl.byBackend].flatMap(([id, { entries }]) => {
    const entry = view.backends.get(id)
    return entry ? [[id, besideDrives(entry, view, entries)] as const] : []
  }))
  byCrawl.set(crawl, listed)
  return listed
}

/** Locator where a crawled file on `entry` lives if stored as an unencrypted replica. */
export const crawlLocatorOf = (entry: Pick<BackendEntry, 'kind'> | undefined, path: string): string =>
  (entry?.kind === 'site' ? `/${path}` : path)

/** The only copy of a content when a person can read it, and so change it, on storage they added. */
export const onlyReadable = ({ replicas: [only, ...others] }: Content): Replica | null =>
  (only && others.length === 0 && !only.encrypted ? only : null)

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
