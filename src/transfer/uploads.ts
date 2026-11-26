import type { Backend, Stored } from '../backends/port'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'
import type { Quota } from '../platform/port'
import type { JobEvent, UploadJob } from './job'
import type { JobStore } from './journal'
import type { Committable, Picked } from './plan'

import { sealedSize } from '../backends/fkn'
import { FKN_BACKEND } from '../domain/types'
import { errorCode } from '../platform/port'
import { transition } from './job'
import { fileOf } from './journal'
import { creation, placeOfJob, planAdd } from './plan'
import { targetsOf } from './policy'

export type { Picked } from './plan'

export type Pause = 'quota' | 'rate' | 'object-cap' | null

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
  refreshQuota: () => Promise<void>
  now?: () => number
  newId?: () => Id
  schedule?: (run: () => void, ms: number) => () => void
}

const PARALLEL = 3
// Room kept free for the small writes that record deletions.
const RESERVE = 4 * 1_048_576
const RATE_PAUSE_MS = 5 * 60_000
const PROGRESS_MS = 100
const PAUSES: ReadonlySet<string> = new Set(['quota', 'rate', 'object-cap'])
const ACTIVE: ReadonlySet<string> = new Set(['queued', 'uploading', 'stored'])

const timeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export const createUploads = (options: UploadsOptions): Uploads => {
  const { library, backends, journal, tabId } = options
  const now = options.now ?? Date.now
  const newId = options.newId ?? (() => crypto.randomUUID())
  const schedule = options.schedule ?? timeout
  const listeners = new Set<() => void>()
  const sources = new Map<Id, Blob>()
  const handles = new Map<Id, FileSystemFileHandle>()
  const flights = new Map<Id, { abort: AbortController, backendId: string }>()
  const committing = new Set<Id>()
  let jobs: UploadJob[] = []
  let pause: Pause = null
  let current: UploadsView = { jobs, pause }
  let rateTimer: (() => void) | null = null
  let progressTimer: (() => void) | null = null
  let closed = false

  const publish = () => {
    progressTimer?.()
    progressTimer = null
    current = { jobs, pause }
    for (const listener of listeners) listener()
  }

  const find = (id: Id) => jobs.find(job => job.id === id)

  const save = (job: UploadJob): Promise<void> =>
    (job.phase === 'done' || job.phase === 'cancelled'
      ? journal.remove(job.id)
      : journal.put({ job, handle: handles.get(job.id) })
    ).catch(() => {})

  const apply = (id: Id, event: JobEvent, persist = true): UploadJob | null => {
    const job = find(id)
    if (!job) return null
    const next = transition(job, event)
    if (next === job) return null
    jobs = jobs.map(existing => (existing.id === id ? next : existing))
    if (persist) void save(next)
    publish()
    return next
  }

  const setPause = (next: Exclude<Pause, null>) => {
    pause = next
    rateTimer?.()
    rateTimer = next === 'rate'
      ? schedule(() => {
        rateTimer = null
        if (pause === 'rate') resume()
      }, RATE_PAUSE_MS)
      : null
    publish()
  }

  const resume = () => {
    rateTimer?.()
    rateTimer = null
    if (pause === null) return
    pause = null
    publish()
    pump()
  }

  const commit = async (job: Committable) => {
    committing.add(job.id)
    try {
      await library.commit(creation(job, library.view()))
    } catch {
      return
    } finally {
      committing.delete(job.id)
    }
    if (apply(job.id, { type: 'committed' })) void options.refreshQuota().catch(() => {})
  }

  const uploaded = async (id: Id, stored: Stored) => {
    const job = apply(id, { type: 'stored', stored }, false)
    if (!job) return
    await save(job)
    const latest = find(id)
    if (latest?.phase === 'stored' && latest.stored) await commit({ ...latest, stored: latest.stored })
  }

  const failed = (id: Id, error: unknown, backendId: string) => {
    const code = errorCode(error) ?? 'unavailable'
    if (backendId !== FKN_BACKEND || !PAUSES.has(code)) return void apply(id, { type: 'failed', code })
    apply(id, { type: 'held' })
    setPause(code as Exclude<Pause, null>)
  }

  const start = (job: UploadJob, source: Blob, backend: Backend) => {
    const abort = new AbortController()
    flights.set(job.id, { abort, backendId: backend.id })
    apply(job.id, { type: 'start' })
    const onProgress = (loaded: number) => {
      const before = find(job.id)
      const next = before && transition(before, { type: 'progress', loaded })
      if (!before || !next || next === before) return
      jobs = jobs.map(existing => (existing.id === job.id ? next : existing))
      progressTimer ??= schedule(publish, PROGRESS_MS)
    }
    backend.put(source, { place: placeOfJob(library.view(), job), signal: abort.signal, onProgress }).then(
      stored => {
        flights.delete(job.id)
        if (abort.signal.aborted && !closed) void backend.remove(stored.replica).catch(() => {})
        else if (!closed) void uploaded(job.id, stored)
        pump()
      },
      (error: unknown) => {
        flights.delete(job.id)
        if (!abort.signal.aborted && !closed) failed(job.id, error, backend.id)
        pump()
      },
    )
  }

  const pump = () => {
    while (!closed && pause === null && flights.size < PARALLEL) {
      const job = jobs.find(candidate => candidate.phase === 'queued' && !flights.has(candidate.id))
      if (!job) return
      const source = sources.get(job.id)
      if (!source) {
        apply(job.id, { type: 'lost' })
        continue
      }
      const backend = backends().get(targetsOf(library.view())[0] ?? FKN_BACKEND)
      if (!backend) return
      const quota = backend.id === FKN_BACKEND ? options.quota() : null
      const flying = [...flights].reduce((sum, [id, flight]) => sum + (flight.backendId === FKN_BACKEND ? sealedSize(find(id)?.size ?? 0) : 0), 0)
      if (quota && sealedSize(job.size) + flying > quota.remaining - RESERVE) return setPause('quota')
      start(job, source, backend)
    }
  }

  const insert = (added: readonly UploadJob[]) => {
    jobs = [...jobs, ...added].sort((a, b) => a.addedAt - b.addedAt)
    publish()
    pump()
  }

  const cancel = (id: Id) => {
    const job = find(id)
    if (!job || !apply(id, { type: 'cancel' })) return
    flights.get(id)?.abort.abort()
    sources.delete(id)
    handles.delete(id)
    const stored = job.phase === 'stored' ? job.stored : null
    if (stored) {
      const remove = () => backends().get(stored.replica.backendId)?.remove(stored.replica).catch(() => {})
      // Its creation batch is already queued, so the bytes go only once a later batch deleting the file is stored.
      if (committing.has(id)) {
        void library.commit([
          { e: 'file', id: job.nodeId, g: 'dead', v: true },
          { e: 'content', id: job.contentId, g: 'dead', v: true },
        ]).then(remove, () => {})
      } else {
        void remove()
      }
    }
    pump()
  }

  const recover = async () => {
    const recovered: UploadJob[] = []
    for (const { job, handle } of await journal.all()) {
      if (closed || find(job.id)) continue
      if (job.owner !== tabId && await options.presence.alive(job.owner)) continue
      let adopted = transition(job, { type: 'adopt', owner: tabId })
      if (adopted.phase === 'done' || adopted.phase === 'cancelled') {
        void save(adopted)
        continue
      }
      if (handle) handles.set(job.id, handle)
      if (adopted.phase === 'queued') {
        const file = handle ? await fileOf(handle, adopted) : null
        if (file) sources.set(job.id, file)
        else adopted = transition(adopted, { type: 'lost' })
      }
      void save(adopted)
      recovered.push(adopted)
    }
    if (closed) return
    insert(recovered)
    for (const job of recovered) {
      if (job.phase === 'stored' && job.stored) void commit({ ...job, stored: job.stored })
    }
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    view: () => current,
    add: async (picked, parentId) => {
      const { drafts, planned } = planAdd(library.view(), picked, parentId, { owner: tabId, now: now(), newId })
      if (drafts.length > 0) void library.commit(drafts).catch(() => {})
      await Promise.all(planned.map(({ job, handle }) => journal.put({ job, handle }).catch(() => {})))
      if (closed) return
      for (const { job, file, handle } of planned) {
        sources.set(job.id, file)
        if (handle) handles.set(job.id, handle)
      }
      insert(planned.map(({ job }) => job))
    },
    cancel,
    retry: id => {
      if (apply(id, { type: 'retry' })) pump()
    },
    resume,
    provide: picked => {
      for (const { file, handle } of picked) {
        const job = jobs.find(candidate => candidate.phase === 'needs-file' && candidate.name === file.name
          && candidate.size === file.size && candidate.modifiedAt === file.lastModified && !sources.has(candidate.id))
        if (!job) continue
        sources.set(job.id, file)
        if (handle) handles.set(job.id, handle)
        apply(job.id, { type: 'found' })
      }
      pump()
    },
    clearFinished: () => {
      const kept = jobs.filter(job => job.phase !== 'done' && job.phase !== 'cancelled')
      if (kept.length === jobs.length) return
      jobs = kept
      publish()
    },
    busy: () => jobs.some(job => ACTIVE.has(job.phase)),
    recover,
    close: () => {
      closed = true
      for (const flight of flights.values()) flight.abort.abort()
      rateTimer?.()
      progressTimer?.()
      listeners.clear()
    },
  }
}
