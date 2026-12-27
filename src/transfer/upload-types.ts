import type { Backend } from '../backends/port'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { Quota } from '../platform/port'
import type { UploadJob } from './job'
import type { JobStore } from './journal'
import type { PackWriter } from './packs'
import type { Picked, Planned } from './plan'
import type { VideoThumbs } from './video-thumbs'

export type { Picked }

/** `away` is a storage that does not answer. Each is looked at again by itself, and ends once nothing waits. */
export type Pause = 'quota' | 'rate' | 'object-cap' | 'away' | null

export type UploadsView = { jobs: readonly UploadJob[], pause: Pause }

/** Which tabs have this library open. A sign-out releases its lock too. */
export type Presence = {
  hold: (tabId: string) => void | { ready: Promise<boolean>, release: () => void }
  alive: (tabId: string) => Promise<boolean>
}

export type Uploads = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  view: () => UploadsView
  add: (picked: readonly Picked[], parentId: Id | null) => Promise<void>
  cancel: (id: Id) => void
  retry: (id: Id) => void
  /** Clears a pause. */
  resume: () => void
  /** Gives sources to `needs-file` jobs, matched by name, size and modification time. */
  provide: (picked: readonly Picked[]) => void
  clearFinished: () => void
  /** Whether this tab has queued, uploading or stored jobs. */
  busy: () => boolean
  /** Takes over the journal's jobs of tabs that are gone, or those assigned to this one. */
  recover: (files?: ReadonlyMap<Id, File>) => Promise<void>
  close: () => void
}

export type UploadsOptions = {
  library: Library
  /** The backends the library's current view names. Uploads go to its primary. */
  backends: () => ReadonlyMap<string, Backend>
  journal: JobStore
  /** Resolves true only when another page has the files and owns the journal entries. */
  handOff?: (planned: readonly Planned[]) => Promise<boolean>
  /** A file reopened or supplied for a job that was already in the journal. */
  onRecoveredFile?: (id: Id, file: File) => void
  tabId: string
  presence: Presence
  /** The last known quota, `null` before the first read. */
  quota: () => Quota | null
  /** On a shortage, first let FKN release reservations left by closed pages. */
  refreshQuota: (options?: { reclaim?: boolean }) => Promise<void>
  /** Hashes and describes every file as it uploads, and makes the pictures of photos. */
  media: MediaTools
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
