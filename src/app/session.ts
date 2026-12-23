import type { LocalHandles } from '../backends/local-handles'
import type { Backend, ByteSource } from '../backends/port'
import type { SiteProvider } from '../backends/site/agent'
import type { Seen } from '../backends/site/session'
import type { Id, PackSlice, Share } from '../domain/types'
import type { Channel, Library, Locks } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { AccountInfo, Platform, Quota } from '../platform/port'
import type { Progress } from '../transfer/collection-share'
import type { DownloadParts, Save } from '../transfer/download'
import type { FolderStore } from '../transfer/folder-store'
import type { JobStore } from '../transfer/journal'
import type { Reconciler } from '../transfer/reconcile'
import type { Presence, Uploads } from '../transfer/uploads'
import type { VideoFrames } from '../transfer/video-thumbs'
import type { Actions } from './actions'
import type { Albums } from './albums'
import type { AppCommands } from './apps'
import type { CrawlStore } from './crawl'
import type { FolderChannel, FolderCommands } from './folders'
import type { GooglePhotos } from './google-photos'
import type { ListedCommands } from './listed'
import type { ProviderCommands } from './providers'
import type { StorageCommands } from './storage'

import { createMemoryLocalHandles } from '../backends/local-handles'
import { createHealth } from '../backends/open'
import { createBackends } from '../backends/registry'
import { shareUrl } from '../domain/share-codec'
import { trashRoots } from '../domain/tree'
import { createLibrary } from '../library/library'
import { platformError } from '../platform/port'
import { createBackfill } from '../transfer/backfill'
import { collect } from '../transfer/collect'
import { createShare, endShare, resumeEnding } from '../transfer/collection-share'
import { downloadFile, downloadSelection, openFile } from '../transfer/download'
import { createFactFinder } from '../transfer/facts'
import { createFolderStore } from '../transfer/folder-store'
import { createPackReader, createPackWriter } from '../transfer/packs'
import { purgeTrash, sweepTrash } from '../transfer/purge'
import { createReconciler } from '../transfer/reconcile'
import { shareFile, stopSharing } from '../transfer/reshare'
import { createUploads } from '../transfer/uploads'
import { createVideoThumbs } from '../transfer/video-thumbs'
import { createActions } from './actions'
import { createAlbums } from './albums'
import { createApps } from './apps'
import { createCrawl } from './crawl'
import { createFolders } from './folders'
import { createGooglePhotos } from './google-photos'
import { createListed } from './listed'
import { createProviders } from './providers'
import { serial } from './serial'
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
  /** The folders on this device that are kept like Drive. */
  folders: FolderCommands
  providers: ProviderCommands
  crawl: CrawlStore
  /** What a person does with the files that Drive only lists. */
  listed: ListedCommands
  quota: QuotaStore
  actions: Actions
  albums: Albums
  /** The FKN apps the person lets add files. */
  apps: AppCommands
  /** The person's Google Photos, made on the first call. `null` where no page can be attached. */
  googlePhotos: () => GooglePhotos | null
  /** Goes on with the uploads of tabs closed since. */
  takeOver: () => Promise<void>
  /** The session's media tools, closed with it. */
  media: MediaTools
  /** The bytes of one small picture. */
  thumb: (slice: PackSlice, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>
  download: { file: (id: Id) => Promise<void>, selection: (ids: readonly Id[]) => Promise<void> }
  /** Ranged reads of a file's content. */
  open: (id: Id) => Promise<ByteSource>
  purge: (ids: readonly Id[]) => Promise<void>
  /** Makes a file's link. Without `places` it opens a file that does not say where it was taken. */
  share: (id: Id, options?: { places?: boolean }) => Promise<void>
  stopSharing: (id: Id) => Promise<void>
  /** Folder and album links, `places` as for `share`. `end` resolves once every copy the link listed is out of its reach. */
  shares: {
    create: (kind: Share['kind'], target: Id, options?: { places?: boolean }, onProgress?: Progress) => Promise<Id>
    end: (id: Id, onProgress?: Progress) => Promise<void>
    url: (share: Share) => string
    /** Opens Social's share window on a link: first thing in a click handler, with nothing awaited before it. */
    social: Platform['social']['share']
  }
  emptyTrash: () => Promise<void>
  /** Whether something would be lost if the tab closed now: a change not stored yet, an upload, a link being made. */
  busy: () => boolean
  close: () => void
}

export type SessionOptions = {
  platform: Platform
  account: AccountInfo
  now: () => number
  /** The origin links are made under. */
  origin: string
  tabId: string
  channel?: (libraryId: string) => Channel
  locks?: Locks
  presence: Presence
  jobs: (libraryId: string) => JobStore
  /** Hashing, media and pictures, off the page. The session closes them. */
  media: MediaTools
  /** Decodes pictures of a video. Without it, videos get no poster and no seek previews. */
  frames?: VideoFrames
  /** The local folders chosen on this device, in memory by default. */
  handles?: (libraryId: string) => LocalHandles
  /** The folders that are kept like Drive on this device, in the device database by default. */
  folders?: (libraryId: string) => FolderStore
  /** Between the tabs that have the same library open. */
  folderChannel?: (libraryId: string) => FolderChannel
  /** A NEW iframe, already in the document, on every call, for a site storage to attach its service's page to. Without it such a storage cannot be reached. */
  mount?: () => HTMLIFrameElement
  /** What this device keeps of the sign-in to a site storage, in memory by default. */
  seen?: (backendId: string) => Seen
  /** The services a site storage can be in, the built-in list by default. */
  providers?: ReadonlyMap<string, SiteProvider>
  /** Random, and the same each time the app opens on this device. Without it a copy that is tried again gets another name. */
  seed?: string
  /** Milliseconds from the first ready sync to the first collection, 60 s by default. */
  collectDelay?: number
  /** Milliseconds an edit waits to be stored together with others. */
  flushDelay?: number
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

/** Says nothing until the library is known, and then all of it. */
const lateChannel = (get: () => Promise<FolderChannel>): FolderChannel => ({
  post: message => void get().then(channel => channel.post(message)).catch(() => {}),
  listen: receive => {
    const stopping = get().then(channel => channel.listen(receive))
    return () => void stopping.then(stop => stop())
  },
})

const deferredHandles = (get: () => Promise<LocalHandles>): LocalHandles => ({
  get: async id => (await get()).get(id),
  set: async (id, handle) => (await get()).set(id, handle),
  remove: async id => (await get()).remove(id),
  permission: async id => (await get()).permission(id),
  request: async id => (await get()).request(id),
})

// Longer than a reload takes, shorter than the time between two syncs.
const RELOAD_MS = 20_000

export const createSession = (options: SessionOptions): Session => {
  // A link made while another is ending could name a copy about to be replaced.
  const oneAtATime = serial()
  const { platform, now } = options
  let crawlRef: CrawlStore | null = null
  let started = false
  const library = createLibrary({
    files: platform.files,
    now,
    channel: options.channel,
    locks: options.locks,
    flushDelay: options.flushDelay,
    onListing: listing => {
      if (!started) crawlRef?.prefetch(listing)
    },
  })
  const handles = deferredHandles(whenKnown(library, options.handles ?? createMemoryLocalHandles))
  const sites = options.mount
    ? { frames: platform.frames, mount: options.mount, providers: options.providers, seen: options.seen }
    : undefined
  const registry = createBackends({ objects: platform.objects, relay: platform.relay, handles, sites })
  const backends = () => registry.for(library.view())
  const health = createHealth(now)
  const quota = createQuota(platform.files)
  const journal = deferredJournal(whenKnown(library, options.jobs))
  const refresh = () => quota.refresh().catch(() => {})
  const packs = createPackWriter({ parts: { library, backends } })
  const videos = options.frames ? createVideoThumbs({ parts: { library, backends }, media: options.media, frames: options.frames }) : undefined
  let photos: GooglePhotos | null = null
  const googlePhotos = () => {
    if (photos || !sites) return photos
    const made = createGooglePhotos({ frames: sites.frames, mount: sites.mount, seen: options.seen?.('google-photos'), id: library.libraryId() ?? undefined })
    made.subscribe(() => {
      if (made.status() !== 'signed-out' && uploads.view().pause === 'signed-out') uploads.resume()
    })
    photos = made
    return made
  }
  const locks = options.locks
  const uploads = createUploads({
    library,
    backends,
    journal,
    remote: {
      // Asked before each one, or photos are downloaded for a storage that then refuses them.
      file: async (origin, signal, onProgress) => {
        if (await storage.status(library.view().storage.primary) !== 'ready') throw Object.assign(new Error('The default storage is not ready.'), { code: 'storage' })
        const source = googlePhotos()
        if (!source) throw platformError('unavailable', 'Google Photos cannot be reached here.')
        return source.file(origin.key, signal, onProgress)
      },
    },
    recoverLock: locks && (run => locks.tryRun(`drive:recover:${library.libraryId()}`, run)),
    importLock: locks && (run => locks.run(`drive:import:${library.libraryId()}`, run)),
    tabId: options.tabId,
    presence: options.presence,
    quota: quota.get,
    refreshQuota: quota.refresh,
    media: options.media,
    unpictured: () => backfill.kick(),
    packs,
    videos,
    now,
  })
  const parts: DownloadParts = { library, backends, seed: options.seed, now, save: options.save, health }
  const reconciler = createReconciler({
    parts,
    locks: options.locks,
    now,
    health,
    // The room of what is gone can be what the end of a link waits for.
    refreshQuota: () => {
      void refresh()
      finishLinks()
    },
  })
  const pictures = createFactFinder({ media: options.media, packs, videos, deviceZone: () => 0 })
  const folders = createFolders(parts, {
    store: whenKnown(library, options.folders ?? createFolderStore),
    handles,
    media: options.media,
    health,
    quota: quota.get,
    refreshQuota: refresh,
    onBrought: (contentId, file) => {
      const { media, thumbs } = library.view().contents.get(contentId) ?? {}
      if (media && !thumbs) void pictures.thumbnail(contentId, file, media.kind)
    },
    locks: options.locks,
    channel: options.folderChannel && lateChannel(whenKnown(library, options.folderChannel)),
    now,
  })
  let making = 0
  const isBusy = () => library.pending() || uploads.busy() || making > 0
  let idle: boolean | undefined
  /**
   * Said for a person with a folder, whose Drive FKN Desktop has to open again after an update, and while uploads are
   * paused, which it takes for a page with nothing to do.
   */
  const sayIdle = (next?: boolean) => {
    if (next === idle) return
    idle = next
    platform.setIdle(next)
  }
  const lookIdle = () => {
    const all = folders.view()
    sayIdle(all.length === 0 && uploads.view().pause === null ? undefined : !isBusy() && all.every(({ status }) => status !== 'working'))
  }
  const stopLooking = [folders, uploads, library].map(({ subscribe }) => subscribe(lookIdle))
  const storage = createStorage(parts, {
    relay: platform.relay,
    handles,
    isKept: folders.overlaps,
    sites,
    site: registry.site,
    changed: () => {
      reconciler.kick()
      goOn()
    },
    onRemoved: id => {
      crawl.forgetBackend(id)
      options.seen?.(id).set(null)
    },
  })
  const crawl = createCrawl({ ...parts, files: platform.files, status: storage.status, now })
  crawlRef = crawl
  const providers = createProviders({ ...parts, refreshQuota: refresh })
  const listed = createListed({ ...parts, now, crawl, track: providers.track })
  const actions = createActions(library, { now })
  const albums = createAlbums(library, { now })
  const apps = createApps(library, { now })
  const thumbs = createPackReader({ parts, health })
  const backfill = createBackfill({ parts, media: options.media, packs, videos, skip: uploads.makesPicture, locks: options.locks, health })
  /** Ends the pause of imports that waited for the default storage, once this device can use it. */
  const goOn = () => {
    if (uploads.view().pause !== 'storage') return
    void storage.status(library.view().storage.primary).then(status => {
      if (status === 'ready' && uploads.view().pause === 'storage') uploads.resume()
    }, () => {})
  }
  let uploading = false
  let paused = uploads.view().pause
  let unwatch = () => {}
  const stopUploads = uploads.subscribe(() => {
    const { jobs, pause } = uploads.view()
    const busy = jobs.some(({ phase }) => phase === 'queued' || phase === 'uploading' || phase === 'stored')
    if (uploading && !busy) backfill.kick()
    uploading = busy
    if (pause === paused) return
    paused = pause
    unwatch()
    const { primary } = library.view().storage
    unwatch = pause === 'storage' ? storage.watch(primary, goOn) : () => {}
    // A storage that refused a photo may wait for the person: then the next one says so, not a pause that ends by itself.
    if (pause === 'busy') void storage.status(primary).then(status => status !== 'ready' && uploads.view().pause === 'busy' && uploads.resume(), () => {})
  })
  let collecting: ReturnType<typeof setTimeout> | undefined
  let seen = library.view()
  /** Ends what a closed tab, another device or a deletion for good left of links half way. */
  const finishLinks = () => void oneAtATime(() => resumeEnding(parts, options.locks)).catch(() => {})
  const counted = async <T>(link: Promise<T>): Promise<T> => {
    making++
    lookIdle()
    return link.finally(() => {
      making--
      lookIdle()
    })
  }

  const stop = library.subscribe(() => {
    if (library.view() !== seen) {
      seen = library.view()
      reconciler.kick()
      goOn()
    }
    if (started || library.status() !== 'ready') return
    started = true
    reconciler.kick()
    backfill.kick()
    void crawl.load().catch(() => {})
    void refresh().then(() => uploads.recover()).catch(() => {})
    void sweepTrash(parts, now()).catch(() => {}).then(finishLinks)
    collecting = setTimeout(() => void collect({ ...parts, journal }, now()).catch(() => {}), options.collectDelay ?? 60_000)
  })

  return {
    account: options.account,
    library,
    backends,
    uploads,
    reconciler,
    storage,
    folders,
    providers,
    crawl,
    listed,
    quota,
    actions,
    albums,
    apps,
    googlePhotos,
    takeOver: async () => {
      if (locks && started && !uploads.busy()) await uploads.recover(RELOAD_MS)
    },
    media: options.media,
    thumb: thumbs.read,
    download: { file: id => downloadFile(parts, id), selection: ids => downloadSelection(parts, ids) },
    open: id => openFile(parts, id),
    purge: ids => purgeTrash(parts, ids).then(finishLinks),
    share: (id, choice) => counted(shareFile({ ...parts, now }, id, choice, health)),
    stopSharing: id => counted(stopSharing(parts, id)),
    shares: {
      create: (kind, target, choice, onProgress) => counted(createShare({ ...parts, now }, { kind, target, ...choice }, onProgress)),
      end: (id, onProgress) => counted(endShare(parts, id, onProgress, oneAtATime)),
      url: share => shareUrl(options.origin, share.manifest.locator, share.manifest.key, share.name, share.kind),
      social: platform.social.share,
    },
    emptyTrash: () => purgeTrash(parts, trashRoots(library.view()).map(node => node.id)).then(finishLinks),
    busy: isBusy,
    close: () => {
      clearTimeout(collecting)
      stop()
      stopUploads()
      unwatch()
      uploads.close()
      for (const stopOne of stopLooking) stopOne()
      sayIdle()
      folders.close()
      pictures.close()
      photos?.close()
      backfill.close()
      videos?.close()
      packs.close()
      options.media.close()
      providers.close()
      crawl.close()
      reconciler.close()
      registry.close()
      library.close()
    },
  }
}
