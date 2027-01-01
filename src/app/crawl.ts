import type { ByteSource } from '../backends/port'
import type { CrawledFile, CrawlState, CrawlStatus, ProviderCrawl } from '../domain/crawl'
import type { BackendEntry, Id } from '../domain/types'
import type { FileEntry, Platform } from '../platform/port'
import type { DownloadParts } from '../transfer/download'
import type { StorageStatus } from './storage'

import { crawlPath, emptyCrawlState, filterCrawledEntries, normalizeCrawlPath, parseCrawlPath } from '../domain/crawl'
import { decodeCrawl, encodeCrawl } from '../library/crawl-codec'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import { followed } from '../transfer/plan'
import { download } from '../transfer/streams'

type Update = (files: readonly CrawledFile[]) => readonly CrawledFile[]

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
  /** Changes what is listed of `backendId`, and what a scan that is under way will list. */
  change: (backendId: Id, update: Update) => void
  /** Clears cached state and deletes persisted `v2/crawl/<id>` when a backend is removed. */
  forgetBackend: (backendId: Id) => void
  open: (backendId: Id, path: string, signal?: AbortSignal) => Promise<ByteSource>
  download: (backendId: Id, path: string) => Promise<void>
  close: () => void
}

export type CrawlDeps = DownloadParts & {
  files: Platform['files']
  status: (id: Id) => Promise<StorageStatus>
  now: () => number
}

const errorLine = (error: unknown) =>
  (error instanceof Error && errorCode(error) === null ? error.message : 'That did not work. Try again.')

const configSignature = (entry: BackendEntry) => JSON.stringify(entry)

const CRAWL_READERS = 16

export const createCrawl = (deps: CrawlDeps): CrawlStore => {
  const { library, backends } = deps
  const listeners = new Set<() => void>()
  const attempted = new Map<Id, string>()
  const inFlight = new Map<Id, Promise<void>>()
  /** What changed on storage while it is being scanned. */
  const missed = new Map<Id, Update[]>()
  const storing = new Map<Id, Promise<void>>()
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

  /** Stores what is listed once the write before is over, so the last of several changes in a row is the one that stays. */
  const persist = (id: Id): Promise<void> => {
    const next = (storing.get(id) ?? Promise.resolve()).then(async () => {
      const crawl = byBackend.get(id)
      if (storing.get(id) !== next || !crawl) return
      const bytes = await encodeCrawl(crawl)
      if (!closed) await deps.files.write(crawlPath(id), bytes)
    }).catch(() => {})
    storing.set(id, next)
    return next
  }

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
      const backend = backends().get(id)
      if (!backend?.crawl) return

      status = new Map(status).set(id, 'crawling')
      if (errors.has(id)) {
        const nextErrors = new Map(errors)
        nextErrors.delete(id)
        errors = nextErrors
      }
      publish()

      const hadCached = (byBackend.get(id)?.entries.length ?? 0) > 0
      const partialByPath = new Map<string, CrawledFile>()
      let lastPublished = 0

      try {
        const viewBefore = library.view()
        missed.set(id, [])
        const onProgress = (entries: readonly CrawledFile[]) => {
          if (closed || hadCached || entries.length === 0) return
          for (const file of entries) partialByPath.set(file.path, file)
          const nowMs = Date.now()
          if (lastPublished !== 0 && nowMs - lastPublished < 150) return
          const viewNow = library.view()
          const entryNow = viewNow.backends.get(id)
          if (!entryNow) return
          const initial: readonly CrawledFile[] = [...partialByPath.values()]
          const merged = missed.get(id)?.reduce((files, update) => update(files), initial) ?? initial
          const filtered = filterCrawledEntries(entryNow, viewNow, filterCrawledEntries(entryNow, viewBefore, merged))
          byBackend = new Map(byBackend).set(id, { backendId: id, crawledAt: deps.now(), entries: filtered })
          lastPublished = nowMs
          publish()
        }
        const found: readonly CrawledFile[] = await backend.crawl.list(undefined, onProgress)
        if (closed) return
        const rawEntries = missed.get(id)?.reduce((files, update) => update(files), found) ?? found
        const viewNow = library.view()
        const entryNow = viewNow.backends.get(id)
        if (!entryNow) return
        attempted.set(id, configSignature(entryNow))
        const crawl: ProviderCrawl = {
          backendId: id,
          crawledAt: deps.now(),
          // A copy that was removed during the listing can still be in it.
          entries: filterCrawledEntries(entryNow, viewNow, filterCrawledEntries(entryNow, viewBefore, rawEntries)),
        }
        byBackend = new Map(byBackend).set(id, crawl)
        status = new Map(status).set(id, 'idle')
        publish()
        const drafts = () => followed(library.view(), viewBefore, entryNow, rawEntries, deps.seed)
        if (drafts().length > 0) {
          // Another device can have done this and moved the file since.
          await library.sync()
          if (library.status() === 'ready') void library.commit(drafts()).catch(() => {})
        }
        await persist(id)
      } catch (error) {
        if (closed) return
        if (!hadCached && byBackend.has(id)) {
          const nextBy = new Map(byBackend)
          nextBy.delete(id)
          byBackend = nextBy
        }
        status = new Map(status).set(id, 'error')
        errors = new Map(errors).set(id, errorLine(error))
        publish()
        if (throwOnError) throw error
      }
    })().finally(() => {
      missed.delete(id)
      if (inFlight.get(id) === run) inFlight.delete(id)
    })
    inFlight.set(id, run)
    return run
  }

  const change: CrawlStore['change'] = (backendId, update) => {
    missed.get(backendId)?.push(update)
    const existing = byBackend.get(backendId)
    if (!existing) return
    const entries = update(existing.entries)
    if (entries.length === existing.entries.length && entries.every((file, at) => file === existing.entries[at])) return
    byBackend = new Map(byBackend).set(backendId, { ...existing, entries })
    publish()
    void persist(backendId)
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

  const open: CrawlStore['open'] = (backendId, path, signal) => {
    const normalized = normalizeCrawlPath(path)
    if (!normalized) return Promise.reject(platformError('not-found', 'This file is gone.'))
    const crawl = backends().get(backendId)?.crawl
    if (!crawl) return Promise.reject(platformError('not-found', 'This storage is not available here.'))
    return crawl.open(normalized, signal)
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
    change,
    forgetBackend,
    open,
    download: async (backendId, path) => {
      const { size, read } = await open(backendId, path)
      return (deps.save ?? download)(path.split('/').at(-1) ?? 'file', { size, read: signal => read(0, size, signal) })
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
