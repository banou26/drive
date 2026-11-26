import type { Backend, ByteSource } from '../backends/port'
import type { Id } from '../domain/types'
import type { Channel, Library, Locks } from '../library/library'
import type { AccountInfo, Platform, Quota } from '../platform/port'
import type { Save } from '../transfer/download'
import type { JobStore } from '../transfer/journal'
import type { Presence, Uploads } from '../transfer/uploads'
import type { Actions } from './actions'

import { createFknBackend } from '../backends/fkn'
import { openContent } from '../backends/open'
import { trashRoots } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { createLibrary } from '../library/library'
import { platformError } from '../platform/port'
import { collect } from '../transfer/collect'
import { downloadFile, downloadSelection } from '../transfer/download'
import { purge, sweepTrash } from '../transfer/purge'
import { stopSharing } from '../transfer/reshare'
import { createUploads } from '../transfer/uploads'
import { createActions } from './actions'

export type QuotaStore = { subscribe: (listener: () => void) => () => void, get: () => Quota | null, refresh: () => Promise<void> }

/** Everything one signed-in account uses. Never reused for another account. */
export type Session = {
  account: AccountInfo
  library: Library
  backends: ReadonlyMap<string, Backend>
  uploads: Uploads
  quota: QuotaStore
  actions: Actions
  download: { file: (id: Id) => Promise<void>, selection: (ids: readonly Id[]) => Promise<void> }
  /** Ranged reads of a file's content. */
  open: (id: Id) => Promise<ByteSource>
  purge: (ids: readonly Id[]) => Promise<void>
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

/** A journal that waits for the library id it is named after. */
const deferredJournal = (library: Library, jobs: (libraryId: string) => JobStore): JobStore => {
  let store: JobStore | null = null
  let ready: () => void = () => {}
  const known = new Promise<void>(resolve => {
    ready = resolve
  })
  const check = () => {
    const id = library.libraryId()
    if (store || id === null) return
    store = jobs(id)
    ready()
  }
  library.subscribe(check)
  check()
  const get = async () => {
    await known
    return store as JobStore
  }
  return {
    all: async () => (await get()).all(),
    put: async job => (await get()).put(job),
    remove: async id => (await get()).remove(id),
  }
}

export const createSession = (options: SessionOptions): Session => {
  const { platform, now } = options
  const library = createLibrary({ files: platform.files, now, channel: options.channel, locks: options.locks })
  const backends: ReadonlyMap<string, Backend> = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const quota = createQuota(platform.files)
  const journal = deferredJournal(library, options.jobs)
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
  const parts = { library, backends, save: options.save }
  const actions = createActions(library, { now })
  let collecting: ReturnType<typeof setTimeout> | undefined
  let started = false

  const stop = library.subscribe(() => {
    if (started || library.status() !== 'ready') return
    started = true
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
    quota,
    actions,
    download: { file: id => downloadFile(parts, id), selection: ids => downloadSelection(parts, ids) },
    open: id => {
      const view = library.view()
      const node = view.nodes.get(id)
      const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
      return content ? openContent(backends, content) : Promise.reject(platformError('not-found', 'This file is gone.'))
    },
    purge: ids => purge(parts, ids),
    share: actions.share,
    stopSharing: id => stopSharing(parts, id),
    emptyTrash: () => purge(parts, trashRoots(library.view()).map(node => node.id)),
    close: () => {
      clearTimeout(collecting)
      stop()
      uploads.close()
      library.close()
    },
  }
}
