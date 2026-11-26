import type { LocalHandles } from '../backends/local-handles'
import type { Backend, ByteSource } from '../backends/port'
import type { Id } from '../domain/types'
import type { Channel, Library, Locks } from '../library/library'
import type { AccountInfo, Platform, Quota } from '../platform/port'
import type { DownloadParts, Save } from '../transfer/download'
import type { JobStore } from '../transfer/journal'
import type { Reconciler } from '../transfer/reconcile'
import type { Presence, Uploads } from '../transfer/uploads'
import type { Actions } from './actions'
import type { StorageCommands } from './storage'

import { createMemoryLocalHandles } from '../backends/local-handles'
import { createHealth, openContent } from '../backends/open'
import { createBackends } from '../backends/registry'
import { trashRoots } from '../domain/tree'
import { isFile } from '../domain/types'
import { createLibrary } from '../library/library'
import { platformError } from '../platform/port'
import { collect } from '../transfer/collect'
import { downloadFile, downloadSelection } from '../transfer/download'
import { purge, sweepTrash } from '../transfer/purge'
import { createReconciler } from '../transfer/reconcile'
import { prepareShare, stopSharing } from '../transfer/reshare'
import { createUploads } from '../transfer/uploads'
import { createActions } from './actions'
import { createStorage } from './storage'

export type QuotaStore = { subscribe: (listener: () => void) => () => void, get: () => Quota | null, refresh: () => Promise<void> }

/** Everything one signed-in account uses. Never reused for another account. */
export type Session = {
  account: AccountInfo
  library: Library
  /** The backends the library's current view names. */
  backends: () => ReadonlyMap<string, Backend>
  uploads: Uploads
  reconciler: Reconciler
  storage: StorageCommands
  quota: QuotaStore
  actions: Actions
  download: { file: (id: Id) => Promise<void>, selection: (ids: readonly Id[]) => Promise<void> }
  /** Ranged reads of a file's content. */
  open: (id: Id) => Promise<ByteSource>
  purge: (ids: readonly Id[]) => Promise<void>
  /** Makes the FKN copy a link reaches first when the file has none. */
  share: (id: Id) => Promise<void>
  stopSharing: (id: Id) => Promise<void>
  emptyTrash: () => Promise<void>
  close: () => void
}

export type SessionOptions = {
  platform: Platform
  account: AccountInfo
  now: () => number
  tabId: string
  channel?: (libraryId: string) => Channel
  locks?: Locks
  presence: Presence
  jobs: (libraryId: string) => JobStore
  /** The local folders chosen on this device, in memory by default. */
  handles?: (libraryId: string) => LocalHandles
  /** Milliseconds from the first ready sync to the first collection, 60 s by default. */
  collectDelay?: number
  /** How a download reaches the disk; the service worker route by default. */
  save?: Save
}

const createQuota = (files: Platform['files']): QuotaStore => {
  const listeners = new Set<() => void>()
  let current: Quota | null = null
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    get: () => current,
    refresh: async () => {
      current = await files.quota()
      for (const listener of listeners) listener()
    },
  }
}

/** A device store named after the library id, made once that id is known. */
const whenKnown = <T>(library: Library, make: (libraryId: string) => T): () => Promise<T> => {
  let made: { value: T } | null = null
  let ready: () => void = () => {}
  const known = new Promise<void>(resolve => {
    ready = resolve
  })
  const check = () => {
    const id = library.libraryId()
    if (made || id === null) return
    made = { value: make(id) }
    ready()
  }
  library.subscribe(check)
  check()
  return async () => {
    await known
    return (made as { value: T }).value
  }
}

const deferredJournal = (get: () => Promise<JobStore>): JobStore => ({
  all: async () => (await get()).all(),
  put: async job => (await get()).put(job),
  remove: async id => (await get()).remove(id),
})

const deferredHandles = (get: () => Promise<LocalHandles>): LocalHandles => ({
  get: async id => (await get()).get(id),
  set: async (id, handle) => (await get()).set(id, handle),
  remove: async id => (await get()).remove(id),
  permission: async id => (await get()).permission(id),
  request: async id => (await get()).request(id),
})

export const createSession = (options: SessionOptions): Session => {
  const { platform, now } = options
  const library = createLibrary({ files: platform.files, now, channel: options.channel, locks: options.locks })
  const handles = deferredHandles(whenKnown(library, options.handles ?? createMemoryLocalHandles))
  const registry = createBackends({ objects: platform.objects, relay: platform.relay, handles })
  const backends = () => registry.for(library.view())
  const health = createHealth(now)
  const quota = createQuota(platform.files)
  const journal = deferredJournal(whenKnown(library, options.jobs))
  const refresh = () => quota.refresh().catch(() => {})
  const uploads = createUploads({
    library,
    backends,
    journal,
    tabId: options.tabId,
    presence: options.presence,
    quota: quota.get,
    refreshQuota: refresh,
    now,
  })
  const parts: DownloadParts = { library, backends, save: options.save, health }
  const reconciler = createReconciler({ parts, locks: options.locks, now, health })
  const storage = createStorage(parts, { relay: platform.relay, handles, changed: reconciler.kick })
  const actions = createActions(library, { now })
  let collecting: ReturnType<typeof setTimeout> | undefined
  let started = false
  let seen = library.view()

  const stop = library.subscribe(() => {
    if (library.view() !== seen) {
      seen = library.view()
      reconciler.kick()
    }
    if (started || library.status() !== 'ready') return
    started = true
    reconciler.kick()
    void uploads.recover()
    void sweepTrash(parts, now()).catch(() => {})
    void refresh()
    collecting = setTimeout(() => void collect({ ...parts, journal }, now()).catch(() => {}), options.collectDelay ?? 60_000)
  })

  return {
    account: options.account,
    library,
    backends,
    uploads,
    reconciler,
    storage,
    quota,
    actions,
    download: { file: id => downloadFile(parts, id), selection: ids => downloadSelection(parts, ids) },
    open: id => {
      const view = library.view()
      const node = view.nodes.get(id)
      const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
      return content ? openContent(backends(), content, undefined, health) : Promise.reject(platformError('not-found', 'This file is gone.'))
    },
    purge: ids => purge(parts, ids),
    share: id => prepareShare(parts, id, health).then(() => actions.share(id)),
    stopSharing: id => stopSharing(parts, id),
    emptyTrash: () => purge(parts, trashRoots(library.view()).map(node => node.id)),
    close: () => {
      clearTimeout(collecting)
      stop()
      uploads.close()
      reconciler.close()
      library.close()
    },
  }
}
