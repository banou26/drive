import type { Health } from '../backends/open'
import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, Id, LibraryView, Replica } from '../domain/types'
import type { Library, Locks } from '../library/library'
import type { PlatformErrorCode } from '../platform/port'
import type { LeavingCopy, MisplacedCopy } from './policy'
import type { Parts } from './purge'

import { openContent } from '../backends/open'
import { isPack } from '../domain/photos'
import { FKN_BACKEND } from '../domain/types'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import {
  freePlace, isTaken, leave, leaveCopy, leavingContents, leavingCopies, liveContents, misplacedCopies, missingCopies, placeOf, targetsOf,
} from './policy'

export type BackendProgress = { wanted: number, present: number, misplaced: number, error: PlatformErrorCode | null }

/** Per target: how many live contents it should hold, how many it holds, how many sit at a stale path, and its last error. */
export type ReconcileView = {
  running: boolean
  backends: ReadonlyMap<string, BackendProgress>
}

export type Reconciler = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  view: () => ReconcileView
  subscribeActive: (listener: () => void) => () => void
  /** In-flight non-pack content replications/relocations (`contentId -> backendId`), keeping the same reference until changed. */
  activeView: () => ReadonlyMap<Id, string>
  /** Runs a pass 2 s after the first call since the last one began, so a steady stream of changes cannot hold it off. */
  kick: () => void
  /** Resolves once no pass is running. */
  idle: () => Promise<void>
  close: () => void
}

export type Schedule = (run: () => void, ms: number) => () => void

const KICK_MS = 2_000
const BACKOFF_MS = 5 * 60_000
const MAX_BACKOFF_MS = 60 * 60_000
const SKIP_MS = 60_000
const REMOVERS = 5
const REMOVALS = 200
const LOOK_MS = 1_000
const BACKEND_CODES: ReadonlySet<string> = new Set(['denied', 'unavailable'])

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

/** Removes a copy made or moved just now, unless a content that stays names it. When that fails, a later pass does it. */
export const drop = async (library: Library, backend: Backend, content: Content, replica: Replica): Promise<void> => {
  if (isTaken(library.view(), replica)) return
  await backend.remove(replica).catch(() => library.commit(leaveCopy(content, replica)))
}

/**
 * Copies a content to `target` from its other copies. The replica is stored only when, once the copy is made, the
 * content is still live and still has none there; otherwise the copy is removed. Answers whether it was stored.
 */
export const replicate = async (
  parts: Parts,
  content: Content,
  target: string,
  health?: Health,
  options?: { clearOmit?: boolean },
): Promise<boolean> => {
  const backends = parts.backends()
  const backend = backends.get(target)
  if (!backend) throw platformError('not-found', 'This storage is not available here.')
  const others = { ...content, replicas: content.replicas.filter(replica => replica.backendId !== target) }
  const source = await openContent(backends, others, undefined, health).catch(() => {
    throw platformError('not-found', 'No other copy of this content can be read.')
  })
  const place = placeOf(parts.library.view(), content.id)
  // An FKN copy is what a link hands out, so it gets a key of its own and never the one that opens the other copies.
  const key = target === FKN_BACKEND ? undefined : content.key
  const stored = await backend.put(
    { size: source.size, stream: source.read(0, source.size) },
    { key, place: place ? freePlace(parts.library.view(), target, place) : undefined },
  )
  // Another device may have made the same copy meanwhile, or deleted the file.
  await parts.library.sync()
  const view = parts.library.view()
  const latest = view.contents.get(content.id)
  const gone = target !== FKN_BACKEND && !view.backends.has(target)
  const excluded = !options?.clearOmit && (latest?.omitted?.includes(target) ?? false)
  if (gone || excluded || !latest || !placeOf(view, content.id) || latest.replicas.some(replica => replica.backendId === target)) {
    await drop(parts.library, backend, content, stored.replica)
    return false
  }
  const { backendId, ...replica } = stored.replica
  const v = stored.key === latest.key ? replica : { ...replica, key: stored.key }
  const clear = options?.clearOmit && latest.omitted?.includes(backendId)
    ? [{ e: 'content', id: content.id, g: 'omit', k: backendId, v: false } as const]
    : []
  await parts.library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }, ...clear])
  // Whoever ended the content before that was stored did not hear of this copy.
  await parts.library.sync()
  await drop(parts.library, backend, content, stored.replica)
  return true
}

/** Moves a readable copy to its place. The new locator is stored before the old copy is removed. */
export const relocate = async (parts: Parts, { content, replica, place }: MisplacedCopy): Promise<void> => {
  const backend = parts.backends().get(replica.backendId)
  if (!backend?.move) return
  const moved = await backend.move(replica, freePlace(parts.library.view(), replica.backendId, place), content.sha256)
  if (moved.locator === replica.locator) return
  await parts.library.sync()
  const latest = parts.library.view().contents.get(content.id)?.replicas.find(each => each.backendId === replica.backendId)
  if (latest?.locator !== replica.locator) return drop(parts.library, backend, content, moved)
  const { backendId, ...v } = moved
  await parts.library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }])
  await parts.library.sync()
  await drop(parts.library, backend, content, moved)
  await drop(parts.library, backend, content, replica)
}

/** `contentId` is empty for one that is not about a single content. */
type Task = { contentId: string, backendId: string, run: () => Promise<unknown> }

/**
 * Makes the stored copies match `targetsOf` and `placeOf` in the background, and removes those that are leaving first.
 * Its work is derived from the view alone. `refreshQuota` is called once copies on FKN are gone.
 */
export const createReconciler = (options: {
  parts: Parts
  locks?: Locks
  now: () => number
  schedule?: Schedule
  parallel?: number
  health?: Health
  refreshQuota?: () => void
}): Reconciler => {
  const { parts, now } = options
  const { library } = parts
  const schedule = options.schedule ?? timeout
  const listeners = new Set<() => void>()
  const activeListeners = new Set<() => void>()
  const backoff = new Map<string, { until: number, delay: number }>()
  const failing = new Map<string, { error: PlatformErrorCode, until: number }>()
  const inFlight = new Map<string, { contentId: Id, backendId: string }>()
  let timer: (() => void) | null = null
  let current: Promise<void> | null = null
  let again = false
  let kicked = false
  let closed = false
  let version = 0
  let cached: { view: LibraryView, version: number, result: ReconcileView } | null = null
  let activeSnapshot: ReadonlyMap<Id, string> = new Map()

  const publish = () => {
    version++
    for (const listener of listeners) listener()
  }

  const sameActive = (a: ReadonlyMap<Id, string>, b: ReadonlyMap<Id, string>): boolean => {
    if (a.size !== b.size) return false
    for (const [k, v] of a) if (b.get(k) !== v) return false
    return true
  }

  const publishActive = () => {
    const view = library.view()
    const next = new Map<Id, string>()
    for (const entry of inFlight.values()) {
      const content = view.contents.get(entry.contentId)
      if (content && !isPack(content) && !next.has(entry.contentId)) next.set(entry.contentId, entry.backendId)
    }
    if (sameActive(next, activeSnapshot)) return
    activeSnapshot = next
    for (const listener of activeListeners) listener()
  }

  const ready = () => !closed && library.status() === 'ready'
  const keyOf = ({ contentId, backendId }: Omit<Task, 'run'>) => `${contentId}\0${backendId}`
  const waiting = (task: Omit<Task, 'run'>) =>
    (backoff.get(keyOf(task))?.until ?? 0) > now() || (failing.get(task.backendId)?.until ?? 0) > now()

  const holdOff = (key: string) => {
    const delay = Math.min(MAX_BACKOFF_MS, 2 * (backoff.get(key)?.delay ?? BACKOFF_MS / 2))
    backoff.set(key, { until: now() + delay, delay })
  }

  const settle = (task: Task, error?: unknown) => {
    if (error === undefined) {
      backoff.delete(keyOf(task))
      // That a storage lets go of a copy does not mean it takes a new one.
      if (task.contentId !== '' && failing.delete(task.backendId)) publish()
      return
    }
    holdOff(keyOf(task))
    const code = errorCode(error)
    // A copy that cannot be removed says nothing of whether the files a person has are up to date there.
    if (task.contentId !== '' && code && BACKEND_CODES.has(code)) {
      const prev = failing.get(task.backendId)?.error
      failing.set(task.backendId, { error: code, until: now() + SKIP_MS })
      if (prev !== code) publish()
    }
  }

  const leavingOn = (backendId: string) => leavingCopies(library.view())
    .filter(({ contentId, replica }) => replica.backendId === backendId && !waiting({ contentId, backendId }))

  /**
   * Removes the copies that are leaving from one storage, and ends each content with its last copy. One that fails is
   * tried again later, after the others. Rejects when the storage removes none.
   */
  const erase = async (backendId: string): Promise<void> => {
    // Another device may have removed one since and stored a new file at its path, or made a file that uses it.
    let look = { at: now(), done: library.sync() }
    await look.done
    if (!ready()) return
    const tried = ({ contentId }: LeavingCopy) => Number(backoff.has(keyOf({ contentId, backendId })))
    const copies = leavingOn(backendId).sort((a, b) => tried(a) - tried(b)).slice(0, REMOVALS)
    // Nothing goes before the deletion is stored: a commit resolves once everything said before it is.
    if (library.pending()) await library.commit(copies.slice(0, 1).map(({ contentId }) => leave(contentId)))
    const removed: LeavingCopy[] = []
    const failures: unknown[] = []
    const isOut = () => failures.some(error => errorCode(error) === 'unavailable')
    await pool(copies, REMOVERS, async ({ contentId, replica }) => {
      if (now() - look.at >= LOOK_MS) look = { at: now(), done: library.sync() }
      await look.done
      const view = library.view()
      if (!ready() || isOut() || !leavingContents(view).has(contentId)) return
      try {
        if (!isTaken(view, replica)) await parts.backends().get(backendId)?.remove(replica, view.contents.get(contentId)?.sha256)
        removed.push({ contentId, replica })
      } catch (error) {
        holdOff(keyOf({ contentId, backendId }))
        failures.push(error ?? 'failed')
      }
    })
    const { contents } = library.view()
    await library.commit(removed.flatMap(({ contentId: id, replica: { locator } }): Draft[] => {
      const replicas = contents.get(id)?.replicas ?? []
      // One that another device has moved meanwhile goes from its new place in the next round.
      if (!replicas.some(replica => replica.backendId === backendId && replica.locator === locator)) return []
      return [replicas.length > 1 ? { e: 'content', id, g: 'replica', k: backendId, v: null } : { e: 'content', id, g: 'dead', v: true }]
    }))
    if (backendId === FKN_BACKEND && removed.length > 0) options.refreshQuota?.()
    // A copy that is not where it should be says nothing of the storage.
    const failure = failures.find(error => errorCode(error) !== 'not-found')
    if (failure && removed.length === 0) throw failure
  }

  const removals = (): Task[] =>
    [...new Set(leavingCopies(library.view()).map(copy => copy.replica.backendId))]
      .map(backendId => ({ contentId: '', backendId, run: () => erase(backendId) }))
      .filter(task => parts.backends().has(task.backendId) && !inFlight.has(keyOf(task)) && !waiting(task) && leavingOn(task.backendId).length > 0)

  const tasks = (): Task[] => {
    const view = library.view()
    const backends = parts.backends()
    return [
      ...removals(),
      ...missingCopies(view).map(({ content, target }) =>
        ({ contentId: content.id, backendId: target, run: () => replicate(parts, content, target, options.health) })),
      ...misplacedCopies(view, backends).map(copy =>
        ({ contentId: copy.content.id, backendId: copy.replica.backendId, run: () => relocate(parts, copy) })),
    ].filter(task => backends.has(task.backendId) && !waiting(task))
  }

  const work = async () => {
    try {
      for (let batch = tasks(); batch.length > 0 && ready(); batch = tasks()) {
        const before = library.view()
        let held = false
        await pool(batch, options.parallel ?? 2, async task => {
          if (held || !ready() || waiting(task)) return
          // A long run of copies must not keep what was deleted where it is: the next batch begins with the removals.
          held = task.contentId !== '' && removals().length > 0
          if (held) return
          const key = keyOf(task)
          inFlight.set(key, { contentId: task.contentId, backendId: task.backendId })
          publishActive()
          try {
            await task.run().then(() => settle(task), (error: unknown) => settle(task, error ?? 'failed'))
          } finally {
            inFlight.delete(key)
            publishActive()
          }
        })
        if (library.view() === before && removals().length === 0) return
      }
    } finally {
      if (inFlight.size > 0) {
        inFlight.clear()
        publishActive()
      }
    }
  }

  /** Answers whether the pass came to its end: another tab may hold the lock, and the connection may be lost. */
  const run = async (): Promise<boolean> => {
    const id = library.libraryId()
    if (id === null || !ready()) return false
    if (!options.locks) await work()
    else if (await options.locks.tryRun(`drive:reconcile:${id}`, work) === null) return false
    return ready()
  }

  const fire = () => {
    timer = null
    start()
  }

  const wake = (ended: boolean) => {
    const due = [...backoff.values(), ...failing.values()].map(each => each.until).filter(until => until > now())
    const at = Math.min(...due, ...(ended ? [] : [now() + BACKOFF_MS]))
    if (!closed && !timer && Number.isFinite(at)) timer = schedule(fire, at - now())
  }

  const start = () => {
    if (closed) return
    if (current) {
      again = true
      return
    }
    current = run().catch(() => false).then(ended => {
      current = null
      if (again) {
        again = false
        start()
      } else {
        wake(ended)
      }
      publish()
    })
    publish()
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    subscribeActive: listener => {
      activeListeners.add(listener)
      return () => {
        activeListeners.delete(listener)
      }
    },
    activeView: () => activeSnapshot,
    view: () => {
      const view = library.view()
      if (cached?.view === view && cached.version === version) return cached.result
      // Packs are copied like any content but are not files, so the counts a person reads leave them out.
      const live = liveContents(view).filter(content => !isPack(content))
      const misplaced = misplacedCopies(view, parts.backends())
      const result: ReconcileView = {
        running: current !== null,
        backends: new Map(targetsOf(view).map(target => {
          const wanted = live.filter(content => !content.omitted?.includes(target))
          return [target, {
            wanted: wanted.length,
            present: wanted.filter(content => content.replicas.some(replica => replica.backendId === target)).length,
            misplaced: misplaced.filter(copy => copy.replica.backendId === target).length,
            error: failing.get(target)?.error ?? null,
          }]
        })),
      }
      cached = { view, version, result }
      return result
    },
    kick: () => {
      if (closed || kicked) return
      kicked = true
      timer?.()
      timer = schedule(() => {
        kicked = false
        fire()
      }, KICK_MS)
    },
    idle: async () => {
      while (current) await current
    },
    close: () => {
      closed = true
      timer?.()
      timer = null
      inFlight.clear()
      activeSnapshot = new Map()
      listeners.clear()
      activeListeners.clear()
    },
  }
}
