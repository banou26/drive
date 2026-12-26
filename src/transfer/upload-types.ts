import type { Backend } from '../backends/port'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { Quota } from '../platform/port'
import type { UploadJob } from './job'
import type { JobStore } from './journal'
import type { PackWriter } from './packs'
import type { Picked } from './plan'
import type { VideoThumbs } from './video-thumbs'

export type { Picked }

/** `away` is a storage that does not answer. Each is looked at again by itself, and ends once nothing waits. */
export type Pause = 'quota' | 'rate' | 'object-cap' | 'away' | null

export type UploadsView = { jobs: readonly UploadJob[], pause: Pause }

/** Which tabs are open: `hold` marks this one alive until it closes. */
export type Presence = { hold: (tabId: string) => void, alive: (tabId: string) => Promise<boolean> }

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
  /** Takes over the journal's jobs of tabs that are gone. Called once, when the library is ready. */
  recover: () => Promise<void>
  close: () => void
}

export type UploadsOptions = {
  library: Library
  /** The backends the library's current view names. Uploads go to its primary. */
  backends: () => ReadonlyMap<string, Backend>
  journal: JobStore
  tabId: string
  presence: Presence
  /** The last known quota, `null` before the first read. */
  quota: () => Quota | null
  /** Rejects while FKN does not answer. */
  refreshQuota: () => Promise<void>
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
