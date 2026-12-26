import type { Backend, Stored } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Quota } from '../platform/port'
import type { JobEvent, UploadJob } from './job'
import type { Committable, Facts } from './plan'
import type { Pause, Uploads, UploadsOptions, UploadsView } from './upload-types'

import { roomIn, sealedSize } from '../backends/fkn'
import { photoInDrive } from '../domain/photos'
import { FKN_BACKEND, isFile } from '../domain/types'
import { errorCode, platformError } from '../platform/port'
import { createFactFinder } from './facts'
import { transition } from './job'
import { takeOver } from './journal'
import { creation, joining, linking, mayRepeat, mimeOf, placeOfJob, planAdd, repeatOf } from './plan'
import { isLeaving, placeFor, targetsOf } from './policy'

export type { Pause, Picked, Presence, Remote, Uploads, UploadsOptions, UploadsView } from './upload-types'

const PARALLEL = 3
// Imports under way at a time, those whose picture is still being made included.
const MAX_HELD = 6
// An import over this size waits while another upload over it is on its way, so that photos always have slots left.
const LARGE = 100_000_000
const PAUSE_MS = 5 * 60_000
// A storage that stays away is asked less and less often, since the question can load a whole page of a service.
const AWAY_LOOK_MS = 5_000
const MAX_AWAY_LOOK_MS = 60_000
const PROGRESS_MS = 100
// What FKN storage refuses for. These pause the uploads in place of failing one.
const PAUSES: ReadonlySet<string> = new Set(['quota', 'rate', 'object-cap'])
// Said by a storage, these are about the storage and not about the file.
const OUTAGES: ReadonlySet<string> = new Set(['unavailable', 'denied'])
const ACTIVE: ReadonlySet<string> = new Set(['queued', 'uploading', 'stored'])

const isOver = ({ phase }: UploadJob) => phase === 'done' || phase === 'cancelled'

const timeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export const createUploads = (options: UploadsOptions): Uploads => {
  const { library, backends, journal, remote, tabId } = options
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
  const sources = new Map<Id, Blob>()
  const handles = new Map<Id, FileSystemFileHandle>()
  /** `quota` is the one known when its bytes began to go, as any read later counts them already. */
  const flights = new Map<Id, { abort: AbortController, backendId: string, quota?: Quota | null }>()
  // Those whose file is being made over bytes already stored, too late to give it an album.
  const joined = new Set<Id>()
  const pictured = new Set<Id>()
  // The imports under way, from their fetch until their picture is made. One back in the queue is none of them.
  const held = new Set<Id>()
  // Every job this tab has had, even before it is in `jobs` and after it left, so that `recover` never takes it again.
  const own = new Set<Id>()
  // Settles once every folder made so far is stored.
  let folders: Promise<void> = Promise.resolve()
  let importing: ReadonlySet<string> | null = null
  let jobs: UploadJob[] = []
  let pause: Pause = null
  // Whether the pause stops files from this device too, and not only imports.
  let stopped = false
  let current: UploadsView = { jobs, pause }
  let pauseTimer: (() => void) | null = null
  let looks = 0
  let progressTimer: (() => void) | null = null
  let closed = false
  // Ends this tab's turn to import, while it has one.
  let endTurn: (() => void) | null = null
  let turnAsked = false

  const publish = () => {
    progressTimer?.()
    progressTimer = null
    current = { jobs, pause }
    for (const listener of listeners) listener()
  }

  const find = (id: Id) => jobs.find(job => job.id === id)

  const save = (changed: readonly UploadJob[]) => Promise.all([
    journal.remove(changed.filter(isOver).map(job => job.id)),
    journal.put(changed.filter(job => !isOver(job)).map(job => ({ job, handle: handles.get(job.id) }))),
  ]).catch(() => {})

  /** Replaces each job by what `edit` makes of it, in one new list, and answers the changed ones. The caller publishes. */
  const change = (edit: (job: UploadJob) => UploadJob, persist = true): UploadJob[] => {
    const changed: UploadJob[] = []
    jobs = jobs.map(job => {
      const next = edit(job)
      if (next === job) return job
      changed.push(next)
      if (next.origin && ACTIVE.has(next.phase) !== ACTIVE.has(job.phase)) importing = null
      return next
    })
    if (persist) void save(changed)
    return changed
  }

  const apply = (id: Id, event: JobEvent, persist = true): UploadJob | null => {
    const [next] = change(job => (job.id === id ? transition(job, event) : job), persist)
    if (!next) return null
    publish()
    return next
  }

  const report = (id: Id, loaded: number) => {
    const [next] = change(job => (job.id === id ? transition(job, { type: 'progress', loaded }) : job), false)
    if (next) progressTimer ??= schedule(publish, PROGRESS_MS)
  }

  /** Stops what still runs for a job and lets go of its bytes. */
  const release = (id: Id) => {
    flights.get(id)?.abort.abort()
    facts.forget(id)
    sources.delete(id)
    handles.delete(id)
    held.delete(id)
  }

  const setPause = (next: Exclude<Pause, null>, all: boolean) => {
    pause = next
    stopped = all
    pauseTimer?.()
    pauseTimer = next === 'signed-out' || next === 'storage' ? null
      : next === 'rate' || next === 'busy' ? schedule(resume, PAUSE_MS)
        : schedule(look, next === 'away' ? Math.min(AWAY_LOOK_MS * 2 ** looks, MAX_AWAY_LOOK_MS) : PAUSE_MS)
    publish()
  }

  const pauseFetching = (next: 'busy' | 'signed-out' | 'storage') => {
    if (pause === null) setPause(next, false)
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
    setPause('away', true)
  }

  const clearPause = () => {
    pauseTimer?.()
    pauseTimer = null
    looks = 0
    pause = null
    stopped = false
  }

  const resume = () => {
    if (pause === null) return
    clearPause()
    publish()
    pump()
  }

  const commit = async (job: Committable, learned?: Facts) => {
    const known = learned ?? await facts.known(job.id)
    if (closed || find(job.id)?.phase !== 'stored') return
    // A reload before the commit is stored has only this to go on.
    void journal.put([{ job, handle: handles.get(job.id), facts: known }]).catch(() => {})
    if (known.media && sources.has(job.id)) pictured.add(job.contentId)
    try {
      await library.commit(creation(job, library.view(), known))
    } catch {
      return
    }
    if (!apply(job.id, { type: 'committed' })) return
    // Another import of the same photo waits for this, but not for the picture.
    pump()
    void options.refreshQuota().catch(() => {})
    const source = sources.get(job.id)
    const making = source && known.media ? facts.thumbnail(job.contentId, source, known.media.kind) : true
    if (!jobs.some(({ phase }) => ACTIVE.has(phase))) facts.store()
    if (!source || !await making) {
      pictured.delete(job.contentId)
      options.unpictured?.()
    }
    release(job.id)
    pump()
  }

  const uploaded = async (id: Id, stored: Stored) => {
    const job = apply(id, { type: 'stored', stored }, false)
    if (!job) return
    // An import is journaled as stored only with what the upload learned, by `commit`: it can be fetched again until then.
    if (!job.origin) await save([job])
    const latest = find(id)
    if (latest?.phase === 'stored' && latest.stored) await commit({ ...latest, stored: latest.stored })
  }

  const failed = async (id: Id, error: unknown, backendId: string) => {
    const code = errorCode(error) ?? 'unavailable'
    // Without a network every try fails at once, so none counts and all files wait, however long it takes.
    const next = backendId === FKN_BACKEND && PAUSES.has(code) ? code as Exclude<Pause, null>
      : code === 'unavailable' && !await answers() ? 'away' : null
    flights.delete(id)
    held.delete(id)
    if (closed) return
    if (next) {
      const job = apply(id, { type: 'held' })
      return setPause(next, next !== 'quota' || !job?.origin)
    }
    const job = apply(id, { type: 'failed', code })
    if (!job?.origin || job.phase !== 'failed') return
    release(id)
    if (OUTAGES.has(code)) pauseFetching('busy')
  }

  const notFetched = async (id: Id, error: unknown) => {
    const { code } = (error ?? {}) as { code?: unknown }
    const reason = errorCode(error) ?? 'unavailable'
    const isForPerson = code === 'signed-out' || code === 'storage'
    // Where the storage does not answer either, the network is away.
    const isAway = !isForPerson && reason === 'unavailable' && !await answers()
    flights.delete(id)
    held.delete(id)
    if (closed) return
    apply(id, isForPerson || isAway ? { type: 'held' } : { type: 'failed', code: reason })
    if (isAway) setPause('away', true)
    else if (isForPerson || code === 'busy') pauseFetching(code)
  }

  /**
   * Makes the job's file over a content already stored, or calls `again` to store the bytes when that one is on its way
   * out. With a `fileId` that file only joins the job's album.
   */
  const link = async (job: UploadJob, { contentId, fileId }: { contentId: Id, fileId: Id | null }, again: () => void) => {
    const view = library.view()
    joined.add(job.id)
    await library.commit(fileId === null ? linking(job, view, contentId) : joining(job, view, fileId)).catch(() => {})
    // Whoever removes it looks for files that use it after marking it, so one of the two always sees the other.
    if (fileId === null) await library.sync()
    joined.delete(job.id)
    const content = library.view().contents.get(contentId)
    if (fileId === null && !closed && (library.status() !== 'ready' || !content || isLeaving(content))) return again()
    flights.delete(job.id)
    release(job.id)
    if (!closed) apply(job.id, { type: 'linked', duplicate: fileId !== null })
    pump()
  }

  const put = (job: UploadJob, source: Blob, backend: Backend, abort: AbortController) => {
    flights.set(job.id, { abort, backendId: backend.id, quota: options.quota() })
    const onProgress = (loaded: number) => report(job.id, job.origin ? (job.size + loaded) / 2 : loaded)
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
  const store = (job: UploadJob, source: Blob, backend: Backend, abort: AbortController) => {
    const known = facts.of(job, source)
    if (!mayRepeat(library.view(), job.size)) return put(job, source, backend, abort)
    void known.then(async ({ sha256 }) => {
      if (sha256 && repeatOf(library.view(), job, sha256)) await library.sync()
      if (abort.signal.aborted || closed) {
        flights.delete(job.id)
        return pump()
      }
      const repeat = sha256 ? repeatOf(library.view(), job, sha256) : null
      // It may have been given an album since.
      if (repeat) void link(find(job.id) ?? job, repeat, () => put(job, source, backend, abort))
      else put(job, source, backend, abort)
    })
  }

  // The fetch fills the first half of the bar and the upload the second.
  const start = (queued: UploadJob, backend: Backend) => {
    const abort = new AbortController()
    flights.set(queued.id, { abort, backendId: backend.id })
    const job = apply(queued.id, { type: 'start' }) ?? queued
    const source = sources.get(job.id)
    if (job.origin) held.add(job.id)
    if (source) store(job, source, backend, abort)
    else if (job.origin && remote) {
      remote.file(job.origin, abort.signal, loaded => report(job.id, Math.min(loaded, job.size) / 2)).then(
        file => {
          const fetched = closed ? null : apply(job.id, { type: 'fetched', size: file.size, mime: mimeOf(file) }, false)
          if (fetched) {
            sources.set(job.id, file)
            return store(fetched, file, backend, abort)
          }
          flights.delete(job.id)
          pump()
        },
        async (error: unknown) => {
          if (abort.signal.aborted || closed) flights.delete(job.id)
          else await notFetched(job.id, error)
          pump()
        },
      )
    }
  }

  /** Ends the imports whose photo is in Photos already. `present` names the file of each, which joins that import's album. */
  const settle = (present: ReadonlyMap<Id, Id>) => {
    const settled = change(job => (present.has(job.id) ? transition(job, { type: 'linked', duplicate: true }) : job), false)
    publish()
    const view = library.view()
    // They leave the journal once the albums are stored, so a reload before that finds them again.
    library.commit(settled.flatMap(job => joining(job, view, present.get(job.id) as Id)))
      .then(() => journal.remove(settled.map(job => job.id)))
      .catch(() => {})
  }

  /**
   * Whether an import may start, and asks for this tab's turn when it has none. Two tabs at once would store the same
   * photos twice, as neither sees one of the other's before it is saved.
   */
  const isTurn = (): boolean => {
    if (endTurn || !options.importLock) return true
    if (!turnAsked) {
      turnAsked = true
      void options.importLock(async () => {
        // Only the journal names what another tab stored and did not save before it closed or signed out. That tab may be
        // back and save it too, under the same ids, so the library is read after the journal.
        const left = await takeOver(journal, tabId, async () => false, job => closed || own.has(job.id) || !job.origin || job.phase !== 'stored').catch(() => [])
        await library.sync()
        if (library.status() !== 'ready') throw platformError('unavailable', 'The library could not be read.')
        goOn(left)
        turnAsked = false
        if (closed) return
        await new Promise<void>(resolve => {
          endTurn = resolve
          pump()
        })
      }).catch(() => {
        turnAsked = false
      })
    }
    return false
  }

  /** The bytes FKN storage still takes beside what is on its way there, without limit when it is not where files go. */
  const room = (): number => {
    const quota = (targetsOf(library.view())[0] ?? FKN_BACKEND) === FKN_BACKEND ? options.quota() : null
    if (!quota) return Infinity
    const flying = [...flights]
      .filter(([, flight]) => flight.backendId === FKN_BACKEND && !flight.abort.signal.aborted && (flight.quota === undefined || flight.quota === quota))
      .reduce((sum, [id]) => sum + sealedSize(find(id)?.size ?? 0), 0)
    return roomIn(quota) - flying
  }

  /**
   * The next import to fetch, if one may be. Those before it whose photo is in Photos already end here, all at once. One
   * that does not fit is passed over, and answered once no other fits or waits for one on its way.
   */
  const nextImport = (): UploadJob | undefined => {
    if (!remote || pause !== null || held.size >= MAX_HELD) return
    const running = jobs.filter(job => job.phase === 'uploading' || job.phase === 'stored')
    const keys = new Set(running.map(job => job.origin?.key))
    // By name alone, since a file that was fetched need not have the size its photo is listed with.
    const names = new Set(running.map(job => job.name))
    const large = running.some(job => job.size > LARGE)
    const view = library.view()
    const present = new Map<Id, Id>()
    const left = room()
    let next: UploadJob | undefined
    let full: UploadJob | undefined
    let waits = false
    for (const job of jobs) {
      if (job.phase !== 'queued' || !job.origin) continue
      const fileId = photoInDrive(view, job.name, job.size)
      if (keys.has(job.origin.key) || names.has(job.name)) {
        waits = true
      } else if (fileId !== null) {
        present.set(job.id, fileId)
      } else if (sealedSize(job.size) > left) {
        full ??= job
      } else if (large && job.size > LARGE) {
        waits = true
      } else {
        next ??= job
        // Before its turn, all that other tabs have saved ends here.
        if (endTurn || !options.importLock) break
      }
    }
    if (present.size > 0) settle(present)
    if (next) return isTurn() ? next : undefined
    return waits ? undefined : full
  }

  /** Whether a job can go on with the bytes that are here. An import FKN storage refused waits until that pause ends. */
  const isReady = ({ id, phase, origin, size }: UploadJob) =>
    phase === 'queued' && sources.has(id) && (!origin || (pause !== 'quota' && sealedSize(size) <= room() && isTurn()))

  // One whose bytes are here goes first, so a file from this device never waits behind an import.
  const pump = () => {
    // With nothing left that waits for its end, there is nothing to look for either.
    if (pause !== null && !jobs.some(({ phase, origin }) => phase === 'queued' && (stopped || origin))) return resume()
    while (!closed && !stopped && flights.size < PARALLEL) {
      const job = jobs.find(isReady) ?? nextImport()
      if (!job) break
      const backend = primary()
      if (!backend) break
      if (sealedSize(job.size) > room()) setPause('quota', !job.origin)
      else start(job, backend)
    }
    if (endTurn && !jobs.some(({ origin, phase }) => origin && (phase === 'uploading' || phase === 'stored'))) {
      endTurn()
      endTurn = null
    }
  }

  // What another tab saves while this one waits for its turn ends here too, or this one would seem to stand still.
  const unwatch = library.subscribe(() => {
    if (turnAsked) pump()
  })

  // What was cancelled leaves the list with the next upload.
  const insert = (added: readonly UploadJob[]) => {
    if (added.some(job => job.origin)) importing = null
    jobs = [...jobs.filter(job => job.phase !== 'cancelled'), ...added].sort((a, b) => a.addedAt - b.addedAt)
    publish()
    pump()
  }

  /**
   * Ends the files that cancelled jobs have already: their creation batch is queued, or they were made over a stored
   * content that turned out to be leaving. Resolves once that is stored, and only then may their bytes go.
   */
  const unmake = async (cancelled: readonly UploadJob[]) => {
    const { nodes } = library.view()
    const made = cancelled.filter(job => nodes.has(job.nodeId))
    if (made.length === 0) return
    await library.commit(made.flatMap((job): Draft[] => [
      { e: 'file', id: job.nodeId, g: 'dead', v: true },
      { e: 'content', id: job.contentId, g: 'dead', v: true },
    ]))
  }

  const cancel = (id: Id) => {
    const job = find(id)
    if (!job || !apply(id, { type: 'cancel' })) return
    release(id)
    const stored = job.phase === 'stored' ? job.stored : null
    void unmake([job]).then(() => stored && backends().get(stored.replica.backendId)?.remove(stored.replica)).catch(() => {})
    // The others may have the room this one lacked, and the next one without sets the pause again.
    if (pause === 'quota') resume()
    else pump()
  }

  const retry = (takes: (job: UploadJob) => boolean) => {
    const retried = change(job => {
      const next = takes(job) ? transition(job, { type: 'retry' }) : job
      // A file from this device may be gone since, and then has to be chosen again.
      return next === job || sources.has(job.id) ? next : transition(next, { type: 'lost' })
    })
    if (retried.length === 0) return
    // Asked for by the person, so it does not wait for a pause that only spares a service that did not answer.
    if (pause === 'busy' && retried.some(job => job.origin)) clearPause()
    publish()
    pump()
  }

  /** Whether the job has made its file. The tab may close before the journal hears of that. */
  const isMade = (job: UploadJob) => {
    const { nodes, contents } = library.view()
    const node = nodes.get(job.nodeId)
    const content = node && isFile(node) ? contents.get(node.contentId) : undefined
    return content !== undefined && !isLeaving(content)
  }

  /** Adds the jobs taken over from the journal that still have to make their file, and saves those whose bytes are stored. */
  const goOn = (found: Awaited<ReturnType<typeof takeOver>>) => {
    if (closed) return
    void journal.remove(found.filter(({ job }) => isMade(job)).map(({ job }) => job.id)).catch(() => {})
    // A turn and a sync may have found the same one.
    const taken = found.filter(({ job }) => !own.has(job.id) && !isMade(job))
    if (taken.length === 0) return
    for (const { job, handle, file } of taken) {
      own.add(job.id)
      if (handle) handles.set(job.id, handle)
      if (file) sources.set(job.id, file)
    }
    insert(taken.map(({ job }) => job))
    for (const { job, facts: learned } of taken) {
      if (job.phase === 'stored' && job.stored) void commit({ ...job, stored: job.stored }, learned)
    }
  }

  /** When each tab that left uploads behind was first seen closed. */
  const closedAt = new Map<string, number>()
  const recover = async (wait = 0) => {
    const open = async (owner: string) => {
      if (await options.presence.alive(owner)) {
        closedAt.delete(owner)
        return true
      }
      if (!closedAt.has(owner)) closedAt.set(owner, now())
      return now() - (closedAt.get(owner) ?? 0) < wait
    }
    const run = () => takeOver(journal, tabId, open, job => closed || own.has(job.id))
    goOn(await (options.recoverLock ? options.recoverLock(run) : run()) ?? [])
    // A turn to import that was refused, as it is while offline, is asked for again.
    pump()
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
      if (drafts.length > 0) folders = library.commit(drafts).catch(() => {})
      for (const { job } of planned) own.add(job.id)
      // An import comes back after a reload, which must not find that its folder never was.
      if (planned.some(({ job }) => job.origin)) {
        await folders
        if (closed) return
      }
      await journal.put(planned.map(({ job, handle }) => ({ job, handle }))).catch(() => {})
      if (closed) return
      for (const { job, file, handle } of planned) {
        if (file) sources.set(job.id, file)
        if (handle) handles.set(job.id, handle)
      }
      // A photo imported again takes the place of its failed import, which must not be the only one for its album.
      const again = new Set(planned.flatMap(({ job: { origin, album } }) => (origin ? [`${origin.key} `, `${origin.key} ${album ?? ''}`] : [])))
      const replaced = again.size > 0
        ? change(job => (job.phase === 'failed' && job.origin && again.has(`${job.origin.key} ${job.album ?? ''}`) ? transition(job, { type: 'cancel' }) : job))
        : []
      for (const { id } of replaced) release(id)
      void unmake(replaced).catch(() => {})
      insert(planned.map(({ job }) => job))
    },
    join: (keys, album) => {
      const taken = new Set<string>()
      change(job => {
        if (!job.origin || !keys.has(job.origin.key) || (job.phase !== 'queued' && job.phase !== 'uploading')) return job
        if ((job.album ?? album) !== album || joined.has(job.id)) return job
        taken.add(job.origin.key)
        return job.album === album ? job : { ...job, album }
      })
      publish()
      return taken
    },
    cancel,
    cancelAll: () => {
      clearPause()
      const cancelled = change(job => (job.phase === 'stored' ? job : transition(job, { type: 'cancel' })))
      for (const { id } of cancelled) release(id)
      void unmake(cancelled).catch(() => {})
      publish()
    },
    retry: id => retry(job => job.id === id),
    retryAll: () => retry(() => true),
    resume: () => (pause === 'away' ? void look() : resume()),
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
      const kept = jobs.filter(job => !isOver(job))
      if (kept.length === jobs.length) return
      jobs = kept
      publish()
    },
    busy: () => jobs.some(job => ACTIVE.has(job.phase) && !(job.origin && job.phase === 'queued')),
    importing: () => {
      importing ??= new Set(jobs.flatMap(job => (job.origin && ACTIVE.has(job.phase) ? [job.origin.key] : [])))
      return importing
    },
    makesPicture: contentId => pictured.has(contentId),
    recover,
    close: () => {
      closed = true
      endTurn?.()
      unwatch()
      for (const flight of flights.values()) flight.abort.abort()
      facts.close()
      pauseTimer?.()
      progressTimer?.()
      listeners.clear()
    },
  }
}
