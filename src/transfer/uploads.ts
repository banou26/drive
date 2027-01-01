import type { Backend, Stored } from '../backends/port'
import type { Id } from '../domain/types'
import type { Quota } from '../platform/port'
import type { JobEvent, UploadJob } from './job'
import type { Committable } from './plan'
import type { Pause, Uploads, UploadsOptions, UploadsView } from './upload-types'

import { roomIn, sealedSize } from '../backends/fkn'
import { FKN_BACKEND, isFile } from '../domain/types'
import { errorCode } from '../platform/port'
import { createFactFinder } from './facts'
import { sameSecond, transition } from './job'
import { takeOver } from './journal'
import { creation, linking, mayRepeat, placeOfJob, planAdd, repeatOf } from './plan'
import { isLeaving, placeFor, targetsOf } from './policy'

export type { Pause, Picked, Presence, Uploads, UploadsOptions, UploadsView } from './upload-types'

const PARALLEL = 3
const PAUSE_MS = 5 * 60_000
// A storage that stays away is asked less and less often, since the question can load a whole page of a service.
const AWAY_LOOK_MS = 5_000
const MAX_AWAY_LOOK_MS = 60_000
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
  const facts = createFactFinder({
    media: options.media,
    packs: options.packs,
    videos: options.videos,
    deviceZone: options.deviceZone ?? (() => -new Date(now()).getTimezoneOffset()),
  })
  const listeners = new Set<() => void>()
  const sources = new Map<Id, File>()
  const handles = new Map<Id, FileSystemFileHandle>()
  /** The quota reading at the start does not include this upload. */
  const flights = new Map<Id, { abort: AbortController, backendId: string, quota: Quota | null }>()
  let jobs: UploadJob[] = []
  let pause: Pause = null
  let current: UploadsView = { jobs, pause }
  let pauseTimer: (() => void) | null = null
  let looks = 0
  let quotaCheck: 'waiting' | 'reading' | null = null
  let progressTimer: (() => void) | null = null
  let closed = false

  const publish = () => {
    progressTimer?.()
    progressTimer = null
    current = { jobs, pause }
    for (const listener of listeners) listener()
  }

  const find = (id: Id) => jobs.find(job => job.id === id)
  const isBusy = () => jobs.some(job => ACTIVE.has(job.phase))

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
    if (next.phase === 'done' || next.phase === 'cancelled') {
      sources.delete(id)
      handles.delete(id)
    }
    jobs = jobs.map(existing => (existing.id === id ? next : existing))
    if (persist) void save(next)
    publish()
    return next
  }

  const setPause = (next: Exclude<Pause, null>) => {
    pause = next
    pauseTimer?.()
    pauseTimer = next === 'rate' ? schedule(resume, PAUSE_MS)
      : schedule(look, next === 'away' ? Math.min(AWAY_LOOK_MS * 2 ** looks, MAX_AWAY_LOOK_MS) : PAUSE_MS)
    publish()
  }

  const primary = () => backends().get(targetsOf(library.view())[0] ?? FKN_BACKEND)

  /** Whether the storage that uploads go to answers at all, be it with a refusal. */
  const answers = (): Promise<boolean> => {
    const backend = primary()
    const asked: Promise<unknown> = backend?.isThere
      ? backend.isThere({ backendId: backend.id, locator: 'drive', encrypted: true, storedSize: 0 })
      : options.refreshQuota()
    return asked.then(() => true, (error: unknown) => (errorCode(error) ?? 'unavailable') !== 'unavailable')
  }

  /** Goes on if the storage answers. What still stands in the way then pauses the uploads again. */
  const look = async () => {
    const isBack = await answers()
    if (closed || pause === null) return
    if (isBack) return resume()
    looks++
    setPause('away')
  }

  const resume = () => {
    if (pause === null) return
    pauseTimer?.()
    pauseTimer = null
    looks = 0
    pause = null
    publish()
    pump()
  }

  const commit = async (job: Committable) => {
    const known = await facts.known(job.id)
    if (closed || find(job.id)?.phase !== 'stored') return
    try {
      await library.commit(creation(job, library.view(), known))
    } catch {
      return
    }
    facts.forget(job.id)
    const source = sources.get(job.id)
    if (!apply(job.id, { type: 'committed' })) return
    void options.refreshQuota().catch(() => {})
    if (known.media && source) facts.thumbnail(job.contentId, source, known.media.kind)
    if (!isBusy()) facts.store()
  }

  const uploaded = async (id: Id, stored: Stored) => {
    const job = apply(id, { type: 'stored', stored }, false)
    if (!job) return
    await save(job)
    const latest = find(id)
    if (latest?.phase === 'stored' && latest.stored) await commit({ ...latest, stored: latest.stored })
  }

  const failed = async (id: Id, error: unknown, backendId: string) => {
    const code = errorCode(error) ?? 'unavailable'
    // Without a network every try fails at once, so none counts and all files wait, however long it takes.
    const next = backendId === FKN_BACKEND && PAUSES.has(code) ? code as Exclude<Pause, null>
      : code === 'unavailable' && !await answers() ? 'away' : null
    flights.delete(id)
    if (closed) return
    if (!next) return void apply(id, { type: 'failed', code })
    apply(id, { type: 'held' })
    setPause(next)
  }

  /** Makes the job's file over a content already stored, or calls `store` when that one is on its way out. */
  const link = async (job: UploadJob, contentId: Id, duplicate: boolean, store: () => void) => {
    if (!duplicate) {
      await library.commit(linking(job, library.view(), contentId)).catch(() => {})
      // Whoever removes it looks for files that use it after marking it, so one of the two always sees the other.
      await library.sync()
      const content = library.view().contents.get(contentId)
      if (!closed && (library.status() !== 'ready' || !content || isLeaving(content))) return store()
    }
    flights.delete(job.id)
    facts.forget(job.id)
    if (!closed) apply(job.id, { type: 'linked', duplicate })
    pump()
  }

  const put = (job: UploadJob, source: Blob, backend: Backend, abort: AbortController) => {
    const onProgress = (loaded: number) => {
      const before = find(job.id)
      const next = before && transition(before, { type: 'progress', loaded })
      if (!before || !next || next === before) return
      jobs = jobs.map(existing => (existing.id === job.id ? next : existing))
      progressTimer ??= schedule(publish, PROGRESS_MS)
      if (quotaCheck === 'waiting' && !before.loaded && loaded) pump()
    }
    const place = placeFor(library.view(), backend.id, placeOfJob(library.view(), job))
    backend.put(source, { place, signal: abort.signal, onProgress }).then(
      stored => {
        flights.delete(job.id)
        if (abort.signal.aborted && !closed) void backend.remove(stored.replica).catch(() => {})
        else if (!closed) void uploaded(job.id, stored)
        pump()
      },
      async (error: unknown) => {
        if (abort.signal.aborted || closed) flights.delete(job.id)
        else await failed(job.id, error, backend.id)
        pump()
      },
    )
  }

  // The same bytes may be stored already: then the hash decides, before anything is stored, whether to store at all.
  const start = (job: UploadJob, source: Blob, backend: Backend) => {
    const abort = new AbortController()
    flights.set(job.id, { abort, backendId: backend.id, quota: options.quota() })
    apply(job.id, { type: 'start' })
    const known = facts.of(job, source)
    if (!mayRepeat(library.view(), job.size)) return put(job, source, backend, abort)
    void known.then(async ({ sha256 }) => {
      if (sha256 && repeatOf(library.view(), job, sha256)) await library.sync()
      if (abort.signal.aborted || closed) {
        flights.delete(job.id)
        return pump()
      }
      const repeat = sha256 ? repeatOf(library.view(), job, sha256) : null
      if (repeat) void link(job, repeat.contentId, repeat.duplicate, () => put(job, source, backend, abort))
      else put(job, source, backend, abort)
    })
  }

  const checkQuota = async () => {
    // A quota read can beat another upload's reservation. The first accepted part confirms it.
    if ([...flights].some(([id, flight]) => flight.backendId === FKN_BACKEND && !find(id)?.loaded)) {
      quotaCheck = 'waiting'
      return
    }
    quotaCheck = 'reading'
    let shortage: 'quota' | 'away' = 'quota'
    try {
      await options.refreshQuota({ reclaim: true })
    } catch (error) {
      if ((errorCode(error) ?? 'unavailable') === 'unavailable') shortage = 'away'
    }
    quotaCheck = null
    // The file, the other uploads and even the default storage can have changed while FKN answered.
    pump(shortage)
  }

  const pump = (ifStillShort?: 'quota' | 'away') => {
    // With nothing left that waits, there is nothing to look for either.
    if (pause !== null && !jobs.some(({ phase }) => phase === 'queued')) return resume()
    while (!closed && quotaCheck !== 'reading' && pause === null && flights.size < PARALLEL) {
      const job = jobs.find(candidate => candidate.phase === 'queued' && !flights.has(candidate.id))
      if (!job) {
        quotaCheck = null
        return
      }
      const source = sources.get(job.id)
      if (!source) {
        apply(job.id, { type: 'lost' })
        continue
      }
      const backend = primary()
      if (!backend) return
      const quota = backend.id === FKN_BACKEND ? options.quota() : null
      const flying = [...flights].reduce((sum, [id, flight]) =>
        sum + (flight.backendId === FKN_BACKEND && flight.quota === quota ? sealedSize(find(id)?.size ?? 0) : 0), 0)
      if (quota && (quotaCheck === 'waiting' || sealedSize(job.size) + flying > roomIn(quota))) {
        if (ifStillShort) return setPause(ifStillShort)
        return void checkQuota()
      }
      quotaCheck = null
      start(job, source, backend)
    }
  }

  const waitingFor = (job: UploadJob, file: File) => job.phase === 'needs-file' && job.name === file.name
    && job.size === file.size && sameSecond(job.modifiedAt, file.lastModified) && !sources.has(job.id)

  const supply = (id: Id, file: File, handle?: FileSystemFileHandle) => {
    sources.set(id, file)
    options.onRecoveredFile?.(id, file)
    if (handle) handles.set(id, handle)
    apply(id, { type: 'found' })
  }

  const insert = (added: readonly UploadJob[], files?: ReadonlyMap<Id, File>) => {
    jobs = [...jobs, ...added].sort((a, b) => a.addedAt - b.addedAt)
    // Closing the tab can leave 'needs-file' in the journal even after the chosen file reached this page.
    if (files?.size) {
      for (const job of jobs) {
        const file = files.get(job.id)
        if (file && waitingFor(job, file)) supply(job.id, file)
      }
    }
    publish()
    pump()
  }

  const cancel = (id: Id) => {
    const job = find(id)
    if (!job || !apply(id, { type: 'cancel' })) return
    flights.get(id)?.abort.abort()
    facts.forget(id)
    const stored = job.phase === 'stored' ? job.stored : null
    const remove = () => stored && backends().get(stored.replica.backendId)?.remove(stored.replica).catch(() => {})
    // Its file may be there: its creation batch is queued already, or it was made over a stored content that turned out to
    // be leaving. Then the bytes go only once a later batch deleting it is stored.
    if (library.view().nodes.has(job.nodeId)) {
      void library.commit([
        { e: 'file', id: job.nodeId, g: 'dead', v: true },
        { e: 'content', id: job.contentId, g: 'dead', v: true },
      ]).then(remove, () => {})
    } else {
      void remove()
    }
    pump()
  }

  /** Whether the job has made its file. The tab may close before the journal hears of that. */
  const isMade = (job: UploadJob) => {
    const { nodes, contents } = library.view()
    const node = nodes.get(job.nodeId)
    const content = node && isFile(node) ? contents.get(node.contentId) : undefined
    return content !== undefined && !isLeaving(content)
  }

  const recover = async (files?: ReadonlyMap<Id, File>) => {
    const taken = await takeOver(journal, tabId, options.presence.alive, id => closed || find(id) !== undefined, files)
    if (closed) return
    const recovered: UploadJob[] = []
    const saving: Promise<void>[] = []
    for (const { job, handle, file } of taken) {
      if (find(job.id)) continue
      if (isMade(job)) {
        saving.push(journal.remove(job.id).catch(() => {}))
        continue
      }
      if (job.phase !== 'done' && job.phase !== 'cancelled') {
        if (handle) handles.set(job.id, handle)
        if (file) {
          sources.set(job.id, file)
          options.onRecoveredFile?.(job.id, file)
        }
        recovered.push(job)
      }
      saving.push(save(job))
    }
    await Promise.all(saving)
    if (closed) return
    insert(recovered, files)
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
      if (planned.length && options.handOff && await options.handOff(planned)) return
      if (closed) return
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
    resume: () => (pause === 'away' ? void look() : resume()),
    provide: picked => {
      for (const { file, handle } of picked) {
        const job = jobs.find(candidate => waitingFor(candidate, file))
        if (job) supply(job.id, file, handle)
      }
      pump()
    },
    clearFinished: () => {
      const kept = jobs.filter(job => job.phase !== 'done' && job.phase !== 'cancelled')
      if (kept.length === jobs.length) return
      jobs = kept
      publish()
    },
    busy: isBusy,
    recover,
    close: () => {
      closed = true
      for (const flight of flights.values()) flight.abort.abort()
      facts.close()
      pauseTimer?.()
      progressTimer?.()
      listeners.clear()
    },
  }
}
