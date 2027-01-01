import type { Stored } from '../backends/port'
import type { Id } from '../domain/types'
import type { PlatformErrorCode } from '../platform/port'

export type Phase = 'queued' | 'uploading' | 'stored' | 'done' | 'failed' | 'cancelled' | 'needs-file'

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
  /** Set when it ended without adding anything: the same bytes under the same name were already in its folder. */
  duplicate?: true
}

export type JobEvent =
  | { type: 'start' }
  | { type: 'progress', loaded: number }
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
      return phase === 'queued' || phase === 'uploading' ? { phase: 'needs-file', loaded: 0 } : null
    case 'found':
      return phase === 'needs-file' ? { phase: 'queued' } : null
    case 'adopt':
      if (phase === 'done' || phase === 'cancelled') return null
      return phase === 'uploading' ? { owner: event.owner, phase: 'queued', loaded: 0 } : { owner: event.owner }
  }
}

/** Whether two millisecond timestamps fall in the same whole second. */
export const sameSecond = (a: number, b: number): boolean => Math.floor(a / 1000) === Math.floor(b / 1000)

/** The job after `event`, or the same object when the event does not apply in its phase. */
export const transition = (job: UploadJob, event: JobEvent): UploadJob => {
  const change = next(job, event)
  return change ? { ...job, ...change } : job
}
