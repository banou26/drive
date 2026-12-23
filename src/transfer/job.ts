import type { Stored } from '../backends/port'
import type { Id } from '../domain/types'
import type { PlatformErrorCode } from '../platform/port'

export type Phase = 'queued' | 'uploading' | 'stored' | 'done' | 'failed' | 'cancelled' | 'needs-file'

/** The item of another service a job's bytes are fetched from. */
export type JobOrigin = { source: 'google-photos', key: string }

/** One file on its way into the library. `nodeId` and `contentId` are fixed at add, so committing it twice is harmless. */
export type UploadJob = {
  id: Id
  owner: string
  nodeId: Id
  contentId: Id
  parentId: Id | null
  name: string
  size: number
  mime: string
  modifiedAt: number
  addedAt: number
  phase: Phase
  loaded: number
  attempts: number
  error: PlatformErrorCode | null
  stored: Stored | null
  /** Set when it ended without adding a file: the same one was there already. */
  duplicate?: true
  /**
   * Set on an import: its bytes are fetched when its turn comes, so it never needs a file from this device. Until then
   * `size` is what the service lists and `mime` is empty.
   */
  origin?: JobOrigin
  /** Minutes east of UTC where it was taken, for a file that does not say it. */
  zone?: number
  starred?: true
  /** The album its file joins. */
  album?: Id
}

export type JobEvent =
  | { type: 'start' }
  | { type: 'progress', loaded: number }
  /** An import's bytes are here, with their real size and type. */
  | { type: 'fetched', size: number, mime: string }
  | { type: 'stored', stored: Stored }
  | { type: 'committed' }
  | { type: 'linked', duplicate: boolean }
  | { type: 'failed', code: PlatformErrorCode }
  | { type: 'held' }
  | { type: 'cancel' }
  | { type: 'retry' }
  | { type: 'lost' }
  | { type: 'found' }
  | { type: 'adopt', owner: string }

/** Failures retried before a job stays failed. */
export const MAX_ATTEMPTS = 2

const CANCELLABLE: readonly Phase[] = ['queued', 'uploading', 'stored', 'failed', 'needs-file']

const next = (job: UploadJob, event: JobEvent): Partial<UploadJob> | null => {
  const { phase } = job
  switch (event.type) {
    case 'start':
      return phase === 'queued' ? { phase: 'uploading', loaded: 0 } : null
    case 'progress':
      return phase === 'uploading' ? { loaded: event.loaded } : null
    case 'fetched':
      return phase === 'uploading' ? { size: event.size, mime: event.mime, loaded: event.size / 2 } : null
    case 'stored':
      return phase === 'uploading' ? { phase: 'stored', stored: event.stored, loaded: job.size } : null
    case 'committed':
      return phase === 'stored' ? { phase: 'done' } : null
    case 'linked':
      if (phase !== 'queued' && phase !== 'uploading') return null
      return event.duplicate ? { phase: 'done', loaded: job.size, duplicate: true } : { phase: 'done', loaded: job.size }
    case 'failed':
      if (phase !== 'uploading') return null
      return job.attempts < MAX_ATTEMPTS
        ? { phase: 'queued', attempts: job.attempts + 1, loaded: 0 }
        : { phase: 'failed', error: event.code }
    case 'held':
      return phase === 'uploading' ? { phase: 'queued', loaded: 0 } : null
    case 'cancel':
      return CANCELLABLE.includes(phase) ? { phase: 'cancelled' } : null
    case 'retry':
      return phase === 'failed' ? { phase: 'queued', attempts: 0, error: null } : null
    case 'lost':
      return !job.origin && (phase === 'queued' || phase === 'uploading') ? { phase: 'needs-file', loaded: 0 } : null
    case 'found':
      return phase === 'needs-file' ? { phase: 'queued' } : null
    case 'adopt':
      if (phase === 'done' || phase === 'cancelled') return null
      return phase === 'uploading' ? { owner: event.owner, phase: 'queued', loaded: 0 } : { owner: event.owner }
  }
}

/** The job after `event`, or the same object when the event does not apply in its phase. */
export const transition = (job: UploadJob, event: JobEvent): UploadJob => {
  const change = next(job, event)
  return change ? { ...job, ...change } : job
}
