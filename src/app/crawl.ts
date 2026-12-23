import type { ByteSource } from '../backends/port'
import type { CrawlState, CrawlStatus, ProviderCrawl } from '../domain/crawl'
import type { Draft } from '../domain/ops'
import type { BackendEntry, FolderNode, Id, LibraryView, Node } from '../domain/types'
import type { FileEntry, Platform } from '../platform/port'
import type { DownloadParts } from '../transfer/download'
import type { StorageStatus } from './storage'

import {
  adoptedNodeOf, crawlLocatorOf, crawlPath, emptyCrawlState, filterCrawledEntries, normalizeCrawlPath, parseCrawlPath,
} from '../domain/crawl'
import { safeName, validName } from '../domain/name'
import { childrenOf, isTrashed } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { decodeCrawl, encodeCrawl } from '../library/crawl-codec'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import { lazy } from '../transfer/download'
import { placeFor, targetsOf } from '../transfer/policy'
import { replicate, tagFor } from '../transfer/reconcile'
import { download } from '../transfer/streams'

/** Separate third-party file index controller, kept distinct from Drive's uploaded library log. */
export type CrawlStore = {
  subscribe: (listener: () => void) => () => void
  /** Same reference until crawl state changes. */
  view: () => CrawlState
  /** Starts reading persisted `v2/crawl/` files from an already-fetched listing in parallel with library sync. */
  prefetch: (listing: ReadonlyMap<string, FileEntry>) => void
  /** Reads persisted `v2/crawl/` indexes from `cloud.fs` once the library is ready (pruning unknown backend files). */
  load: () => Promise<void>
  /** Scans ready external backends not yet attempted in this session. Never touches unauthenticated sites. */
  ensure: () => Promise<void>
  /** Scans `backendId` (or all ready external backends when omitted) and updates its cached crawl index. */
  refresh: (backendId?: Id) => Promise<void>
  /** Removes a deleted or adopted locator from the cached crawl index of `backendId`. */
  dropPath: (backendId: Id, locator: string) => void
  /** Clears cached state and deletes persisted `v2/crawl/<id>` when a backend is removed. */
  forgetBackend: (backendId: Id) => void
  open: (backendId: Id, path: string, size: number, signal?: AbortSignal) => Promise<ByteSource>
  download: (backendId: Id, path: string, size: number) => Promise<void>
  /** Copies a third-party crawled file onto `targetBackendId` and adopts it into Drive while keeping the source replica. */
  adopt: (sourceBackendId: Id, path: string, size: number, modified: number, targetBackendId: string) => Promise<Id>
  close: () => void
}

export type CrawlDeps = DownloadParts & {
  files: Platform['files']
  status: (id: Id) => Promise<StorageStatus>
  now: () => number
  refreshQuota?: () => void
  newId?: () => Id
}

const errorLine = (error: unknown) =>
  (error instanceof Error && errorCode(error) === null ? error.message : 'That did not work. Try again.')

const configSignature = (entry: BackendEntry) => JSON.stringify(entry)

const isLiveFolder = (view: LibraryView) => (node: Node): node is FolderNode =>
  !isFile(node) && !isTrashed(view, node.id)

const buildFolderChain = (
  view: LibraryView,
  dirNames: readonly string[],
  now: number,
  makeId: () => Id,
): { parentId: Id | null, drafts: Draft[] } => {
  const drafts: Draft[] = []
  let parentId: Id | null = null
  for (const dirName of dirNames) {
    const matched: Node | undefined = childrenOf(view, parentId).find(node => isLiveFolder(view)(node) && node.name === dirName)
    if (matched) {
      parentId = matched.id
    } else {
      const dirId = makeId()
      drafts.push(
        { e: 'folder', id: dirId, g: 'born', v: now },
        { e: 'folder', id: dirId, g: 'name', v: dirName },
        { e: 'folder', id: dirId, g: 'parent', v: parentId },
      )
      parentId = dirId
    }
  }
  return { parentId, drafts }
}

const CRAWL_READERS = 16

export const createCrawl = (deps: CrawlDeps): CrawlStore => {
  const { library, backends } = deps
  const makeId = deps.newId ?? (() => crypto.randomUUID())
  const listeners = new Set<() => void>()
  const attempted = new Map<Id, string>()
  const inFlight = new Map<Id, Promise<void>>()
  const adoptQueues = new Map<string, Promise<unknown>>()
  const prefetched = new Map<Id, ProviderCrawl>()
  const prefetching = new Map<Id, Promise<void>>()
  const failedPrefetch = new Set<Id>()
  let latestListing: ReadonlyMap<string, FileEntry> | null = null
  let byBackend = new Map<Id, ProviderCrawl>()
  let status = new Map<Id, CrawlStatus>()
  let errors = new Map<Id, string>()
  let current: CrawlState = emptyCrawlState()
  let closed = false

  const publish = () => {
    current = { byBackend, status, errors }
    for (const listener of listeners) listener()
  }

  const persistCrawl = (id: Id, crawl: ProviderCrawl): Promise<void> =>
    encodeCrawl(crawl)
      .then(bytes => (closed ? undefined : deps.files.write(crawlPath(id), bytes)))
      .catch(() => {})

  const stopLibrary = library.subscribe(() => {
    const known = library.view().backends
    let changed = false
    const nextBy = new Map(byBackend)
    const nextStatus = new Map(status)
    const nextErrors = new Map(errors)
    for (const id of nextBy.keys()) if (!known.has(id)) {
      nextBy.delete(id)
      changed = true
      void deps.files.remove(crawlPath(id)).catch(() => {})
    }
    for (const id of nextStatus.keys()) if (!known.has(id)) {
      nextStatus.delete(id)
      changed = true
    }
    for (const id of nextErrors.keys()) if (!known.has(id)) {
      nextErrors.delete(id)
      changed = true
    }
    for (const id of attempted.keys()) if (!known.has(id)) attempted.delete(id)
    if (changed) {
      byBackend = nextBy
      status = nextStatus
      errors = nextErrors
      publish()
    }
  })

  const pruneOrphans = (listing: ReadonlyMap<string, FileEntry>) => {
    if (closed || library.status() !== 'ready') return
    const known = library.view().backends
    for (const path of listing.keys()) {
      const id = parseCrawlPath(path)
      if (id && !known.has(id)) {
        prefetched.delete(id)
        void deps.files.remove(path).catch(() => {})
      }
    }
  }

  const applyPrefetched = () => {
    if (closed || library.status() !== 'ready') return
    const view = library.view()
    const next = new Map(byBackend)
    let changed = false
    for (const [id, decoded] of prefetched) {
      prefetched.delete(id)
      if (next.has(id)) continue
      const entry = view.backends.get(id)
      if (!entry) continue
      next.set(id, {
        backendId: id,
        crawledAt: decoded.crawledAt,
        entries: filterCrawledEntries(entry, view, decoded.entries),
      })
      changed = true
    }
    if (changed) {
      byBackend = next
      publish()
    }
  }

  const startPrefetchReads = (listing: ReadonlyMap<string, FileEntry>, skipUnknown: boolean) => {
    if (closed) return
    const known = library.view().backends
    const wanted: Array<{ path: string, id: Id }> = []
    for (const path of listing.keys()) {
      const id = parseCrawlPath(path)
      if (!id) continue
      if (skipUnknown && !known.has(id)) continue
      if (byBackend.has(id) || prefetched.has(id) || prefetching.has(id) || failedPrefetch.has(id)) continue
      wanted.push({ path, id })
    }
    if (wanted.length === 0) return
    const batch: Promise<void> = pool(wanted, CRAWL_READERS, async ({ path, id }) => {
      const bytes = await deps.files.read(path).catch(() => null)
      if (closed) return
      if (!bytes) {
        failedPrefetch.add(id)
        return
      }
      const decoded = await decodeCrawl(bytes)
      if (closed) return
      if (decoded === 'corrupt' || decoded === 'unsupported' || decoded.backendId !== id) {
        failedPrefetch.add(id)
        return
      }
      prefetched.set(id, decoded)
    }).catch(() => {}).finally(() => {
      for (const { id } of wanted) {
        if (prefetching.get(id) === batch) prefetching.delete(id)
      }
    })
    for (const { id } of wanted) prefetching.set(id, batch)
  }

  const prefetch = (listing: ReadonlyMap<string, FileEntry>) => {
    if (closed) return
    latestListing = listing
    startPrefetchReads(listing, false)
  }

  const load = async () => {
    if (closed) return
    const listing = latestListing
    latestListing = null
    if (listing !== null) {
      pruneOrphans(listing)
      applyPrefetched()
      if (prefetching.size > 0) {
        await Promise.all([...new Set(prefetching.values())])
        if (!closed) applyPrefetched()
      }
      return
    }
    const listed = await deps.files.list().catch(() => [])
    if (closed) return
    const fresh = new Map(listed.map(item => [item.path, item]))
    pruneOrphans(fresh)
    startPrefetchReads(fresh, true)
    if (prefetching.size > 0) await Promise.all([...new Set(prefetching.values())])
    if (!closed) applyPrefetched()
  }

  const refreshOne = (id: Id, onlyIfNew: boolean, throwOnError: boolean): Promise<void> => {
    const existing = inFlight.get(id)
    if (existing) return existing
    const run = (async () => {
      const config = library.view().backends.get(id)
      if (!config) return
      if (onlyIfNew && attempted.get(id) === configSignature(config)) return
      const readiness = await deps.status(id).catch(() => 'no-service' as const)
      if (readiness !== 'ready' || closed) {
        if (throwOnError && !closed) throw new Error('This storage is not ready.')
        return
      }
      const latestConfig = library.view().backends.get(id)
      if (!latestConfig || closed) return
      attempted.set(id, configSignature(latestConfig))
      const backend = backends().get(id)
      if (!backend?.crawl) return

      status = new Map(status).set(id, 'crawling')
      if (errors.has(id)) {
        const nextErrors = new Map(errors)
        nextErrors.delete(id)
        errors = nextErrors
      }
      publish()

      try {
        const viewBefore = library.view()
        const rawEntries = await backend.crawl.list()
        if (closed) return
        const viewNow = library.view()
        const entryNow = viewNow.backends.get(id)
        if (!entryNow) return
        const crawl: ProviderCrawl = {
          backendId: id,
          crawledAt: deps.now(),
          // A copy that was removed during the listing can still be in it.
          entries: filterCrawledEntries(entryNow, viewNow, filterCrawledEntries(entryNow, viewBefore, rawEntries)),
        }
        byBackend = new Map(byBackend).set(id, crawl)
        status = new Map(status).set(id, 'idle')
        publish()
        await persistCrawl(id, crawl)
      } catch (error) {
        if (closed) return
        status = new Map(status).set(id, 'error')
        errors = new Map(errors).set(id, errorLine(error))
        publish()
        if (throwOnError) throw error
      }
    })().finally(() => {
      if (inFlight.get(id) === run) inFlight.delete(id)
    })
    inFlight.set(id, run)
    return run
  }

  const dropPath = (backendId: Id, locator: string) => {
    const entry = library.view().backends.get(backendId)
    const normalized = entry?.kind === 'site' && locator.startsWith('/') ? locator.slice(1) : locator
    const existing = byBackend.get(backendId)
    if (!existing) return
    const filtered = existing.entries.filter(item => item.path !== normalized)
    if (filtered.length === existing.entries.length) return
    const next: ProviderCrawl = { ...existing, entries: filtered }
    byBackend = new Map(byBackend).set(backendId, next)
    publish()
    void persistCrawl(backendId, next)
  }

  const forgetBackend = (backendId: Id) => {
    attempted.delete(backendId)
    prefetched.delete(backendId)
    failedPrefetch.delete(backendId)
    let changed = false
    if (byBackend.has(backendId)) {
      const next = new Map(byBackend)
      next.delete(backendId)
      byBackend = next
      changed = true
    }
    if (status.has(backendId)) {
      const next = new Map(status)
      next.delete(backendId)
      status = next
      changed = true
    }
    if (errors.has(backendId)) {
      const next = new Map(errors)
      next.delete(backendId)
      errors = next
      changed = true
    }
    if (changed) publish()
    void deps.files.remove(crawlPath(backendId)).catch(() => {})
  }

  const serializeAdopt = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const previous = adoptQueues.get(key) ?? Promise.resolve()
    const next = previous.then(run, run)
    const settled = next.catch(() => {})
    adoptQueues.set(key, settled)
    void settled.then(() => {
      if (adoptQueues.get(key) === settled) adoptQueues.delete(key)
    })
    return next
  }

  const open: CrawlStore['open'] = (backendId, path, size, signal) => {
    const normalized = normalizeCrawlPath(path)
    if (!normalized) return Promise.reject(platformError('not-found', 'This file is gone.'))
    const crawl = backends().get(backendId)?.crawl
    if (!crawl) return Promise.reject(platformError('not-found', 'This storage is not available here.'))
    return crawl.open(normalized, size, signal)
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    view: () => current,
    prefetch,
    load,
    ensure: async () => {
      const ids = [...library.view().backends.keys()]
      await Promise.allSettled(ids.map(id => refreshOne(id, true, false)))
    },
    refresh: async backendId => {
      if (backendId !== undefined) return refreshOne(backendId, false, true)
      const ids = [...library.view().backends.keys()]
      await Promise.allSettled(ids.map(id => refreshOne(id, false, false)))
    },
    dropPath,
    forgetBackend,
    open,
    download: (backendId, path, size) => {
      const normalized = normalizeCrawlPath(path)
      if (!normalized) return Promise.reject(platformError('not-found', 'This file is gone.'))
      const name = normalized.split('/').at(-1) ?? 'file'
      const crawl = backends().get(backendId)?.crawl
      if (!crawl) return Promise.reject(platformError('not-found', 'This storage is not available here.'))
      return (deps.save ?? download)(name, {
        size,
        read: signal => lazy(async () => (await crawl.open(normalized, size, signal)).read(0, size, signal)),
      })
    },
    adopt: (sourceBackendId, path, size, modified, targetBackendId) => {
      const normalized = normalizeCrawlPath(path)
      if (!normalized) return Promise.reject(new Error('This file is gone.'))
      if (sourceBackendId === targetBackendId) return Promise.reject(new Error('Choose another storage.'))

      return serializeAdopt(`${sourceBackendId}\0${normalized}`, async () => {
        const view = library.view()
        const sourceEntry = view.backends.get(sourceBackendId)
        if (!sourceEntry) throw new Error('That storage is gone.')
        if (targetBackendId !== FKN_BACKEND && !view.backends.has(targetBackendId)) throw new Error('That storage is gone.')

        const sourceLocator = crawlLocatorOf(sourceEntry, normalized)
        const existingNode = adoptedNodeOf(view, sourceBackendId, normalized)
        if (existingNode) {
          const existing = view.contents.get(existingNode.contentId)
          if (existing && !existing.replicas.some(replica => replica.backendId === targetBackendId)) {
            await replicate(deps, existing, targetBackendId, deps.health, { clearOmit: true })
            if (targetBackendId === FKN_BACKEND) deps.refreshQuota?.()
          }
          return existingNode.id
        }

        const stores = backends()
        const sourceBackend = stores.get(sourceBackendId)
        if (!sourceBackend?.crawl) throw new Error('This storage is not available here.')
        const targetBackend = stores.get(targetBackendId)
        if (!targetBackend) throw new Error('This storage is not available here.')

        const source = await sourceBackend.crawl.open(normalized, size)
        const latestView = library.view()
        const segments = normalized.split('/')
        const rawFileName = segments.pop() ?? 'file'
        const fileName = validName(rawFileName) ?? safeName(rawFileName)
        const dirNames = segments.map(segment => validName(segment) ?? safeName(segment))
        const now = deps.now()
        const { parentId, drafts: folderDrafts } = buildFolderChain(latestView, dirNames, now, makeId)

        const fileId = makeId()
        const contentId = makeId()
        const tag = tagFor(deps, `${sourceBackendId}\0${normalized}\0${size}\0${modified}`, targetBackendId)
        const place = placeFor(library.view(), targetBackendId, { path: [...dirNames, fileName].join('/'), tag })
        const stored = await targetBackend.put({ size: source.size, stream: source.read(0, source.size) }, { place })
        const { backendId: storedBackendId, ...targetReplica } = stored.replica
        const omitDrafts: Draft[] = targetsOf(library.view())
          .filter(target => target !== sourceBackendId && target !== targetBackendId)
          .map(target => ({ e: 'content', id: contentId, g: 'omit', k: target, v: true }))

        // When this fails the copy stays: a commit that was cut off may be stored all the same.
        await library.commit([
          ...folderDrafts,
          { e: 'content', id: contentId, g: 'blob', v: { size: source.size, mime: 'application/octet-stream', key: stored.key } },
          { e: 'content', id: contentId, g: 'replica', k: sourceBackendId, v: { locator: sourceLocator, encrypted: false, storedSize: source.size } },
          { e: 'content', id: contentId, g: 'replica', k: storedBackendId, v: targetReplica },
          ...omitDrafts,
          { e: 'file', id: fileId, g: 'born', v: now },
          { e: 'file', id: fileId, g: 'name', v: fileName },
          { e: 'file', id: fileId, g: 'parent', v: parentId },
          { e: 'file', id: fileId, g: 'body', v: { contentId, modifiedAt: Number.isSafeInteger(modified) ? modified : now } },
        ])

        dropPath(sourceBackendId, sourceLocator)
        if (targetBackendId === FKN_BACKEND) deps.refreshQuota?.()
        return fileId
      })
    },
    close: () => {
      closed = true
      latestListing = null
      prefetched.clear()
      prefetching.clear()
      failedPrefetch.clear()
      stopLibrary()
      listeners.clear()
    },
  }
}
