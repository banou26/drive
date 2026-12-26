import type { Backend } from '../backends/port'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { Quota } from '../platform/port'
import type { JobOrigin, UploadJob } from './job'
import type { JobStore } from './journal'
import type { PackWriter } from './packs'
import type { Picked, Remote } from './plan'
import type { VideoThumbs } from './video-thumbs'

export type { Picked, Remote }

/**
 * The first four stop every upload, but `quota` over an import stops only imports: FKN storage refuses, or the storage
 * that uploads go to does not answer (`away`). The others stop only the fetching of imports: `busy` is the service they
 * come from not answering, or the storage they go to refusing them, `signed-out` waits for a sign-in, and `storage` for a
 * default storage this device cannot use yet. All but the last two are looked at again by themselves, and each ends once
 * nothing waits for it.
 */
export type Pause = 'quota' | 'rate' | 'object-cap' | 'away' | 'busy' | 'signed-out' | 'storage' | null

export type UploadsView = { jobs: readonly UploadJob[], pause: Pause }

/** Which tabs are open: `hold` marks this one alive until it closes. */
export type Presence = { hold: (tabId: string) => void, alive: (tabId: string) => Promise<boolean> }

export type Uploads = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  view: () => UploadsView
  /** Imports are added once the folders made for them are stored. */
  add: (picked: readonly (Picked | Remote)[], parentId: Id | null) => Promise<void>
  /**
   * Puts the imports with these origin keys into an album, and answers the keys of those that will join it. One being
   * saved or meant for another album does not: it takes a second job, which ends without a download.
   */
  join: (keys: ReadonlySet<string>, album: Id) => ReadonlySet<string>
  cancel: (id: Id) => void
  /** Cancels every unfinished job, except those already `stored`, which end by themselves, and clears a pause. */
  cancelAll: () => void
  retry: (id: Id) => void
  /** Retries every failed job. */
  retryAll: () => void
  /** Clears a pause. */
  resume: () => void
  /** Gives sources to `needs-file` jobs, matched by name, size and modification time. */
  provide: (picked: readonly Picked[]) => void
  clearFinished: () => void
  /** Whether this tab has queued, uploading or stored jobs, queued imports aside, which a reload brings back. */
  busy: () => boolean
  /** The origin keys of the imports queued or under way. The same object until one comes or goes. */
  importing: () => ReadonlySet<string>
  /** Whether the picture of a content is made here from the file it came from, without a download, and has not failed. */
  makesPicture: (contentId: Id) => boolean
  /**
   * Takes over the journal's jobs of tabs that are gone and goes on with imports that wait, once the library is ready,
   * and again whenever it is called.
   * Where other tabs cannot be told to be open (without Web Locks) it is to be called only once. With `wait`, a tab has
   * to be closed for that many ms, as one that reloads reads as closed for a moment and takes its own uploads back.
   */
  recover: (wait?: number) => Promise<void>
  close: () => void
}

export type UploadsOptions = {
  library: Library
  /** The backends the library's current view names. Uploads go to its primary. */
  backends: () => ReadonlyMap<string, Backend>
  journal: JobStore
  /**
   * Fetches an import's file as a Blob of its real type, and rejects once `signal` is aborted. The codes `busy`
   * and `signed-out`, about the service, and `storage`, about where the file would go, pause fetching. Without it
   * imports wait.
   */
  remote?: { file: (origin: JobOrigin, signal: AbortSignal, onProgress: (loaded: number) => void) => Promise<Blob> }
  tabId: string
  presence: Presence
  /** Runs `run` while no other tab runs its own, and answers `null` without running it when one does. */
  recoverLock?: <T>(run: () => Promise<T>) => Promise<T | null>
  /** Runs `run` once no other tab runs its own. This tab imports only during it. */
  importLock?: (run: () => Promise<void>) => Promise<void>
  /** The last known quota, `null` before the first read. */
  quota: () => Quota | null
  /** Rejects while FKN does not answer. */
  refreshQuota: () => Promise<void>
  /** Hashes and describes every file as it uploads, and makes the pictures of photos. */
  media: MediaTools
  /** Called when a picture failed, so `makesPicture` no longer names its content. */
  unpictured?: () => void
  /** Where the pictures of uploaded photos go. Without one, none are made. */
  packs?: PackWriter
  /** Where the poster and seek previews of uploaded videos are made. Without it, none are made. */
  videos?: VideoThumbs
  /** Minutes east of UTC on this device, for photos that do not say where they were taken. */
  deviceZone?: () => number
  now?: () => number
  newId?: () => Id
  schedule?: (run: () => void, ms: number) => () => void
}
