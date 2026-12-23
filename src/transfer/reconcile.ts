import type { Health } from '../backends/open'
import type { Backend } from '../backends/port'
import type { Draft } from '../domain/ops'
import type { Content, Id, LibraryView, Replica } from '../domain/types'
import type { Library, Locks } from '../library/library'
import type { PlatformErrorCode } from '../platform/port'
import type { LeavingCopy, MisplacedCopy } from './policy'
import type { Parts } from './purge'

import { readWhole } from '../backends/open'
import { tagOf } from '../backends/place'
import { isPack } from '../domain/photos'
import { FKN_BACKEND } from '../domain/types'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import {
  hasCopy, isGone, isNamed, isTaken, leaveCopy, leavingContents, leavingCopies, liveContents, markGone, misplacedCopies, missingCopies, placeFor,
  placeOf, targetsOf,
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
const SETTLE_MS = 5_000
const RECHECK_MS = 2_000
const BACKEND_CODES: ReadonlySet<string> = new Set(['denied', 'unavailable'])

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

/**
 * Removes a copy of `content` that was made for nothing, unless a content that stays has one at its place. One that is
 * leaving does not keep it: that one's copy may be removed already. When it fails, a later pass does it.
 */
export const drop = async (library: Library, backend: Backend, content: Content, replica: Replica): Promise<void> => {
  if (isTaken(library.view(), replica)) return
  await backend.remove(replica, content.sha256).catch(() => library.commit(leaveCopy(content, replica)))
}

/**
 * Copies a content to `target` from its other copies, as long as it is live and has none there. Once the copy is made
 * that is looked at again: the replica is stored, or the copy is removed. Answers whether it was stored.
 */
export const replicate = async (
  parts: Parts,
  content: Content,
  target: string,
  health?: Health,
  options?: { clearOmit?: boolean, tag?: string },
): Promise<boolean> => {
  const { library } = parts
  const backends = parts.backends()
  const backend = backends.get(target)
  if (!backend) throw platformError('not-found', 'This storage is not available here.')
  /** The content, unless another device has made the same copy by now, or deleted the file. */
  const wanting = () => {
    const view = library.view()
    const latest = view.contents.get(content.id)
    const gone = target !== FKN_BACKEND && !view.backends.has(target)
    const excluded = !options?.clearOmit && latest?.omitted?.includes(target)
    return gone || excluded || !placeOf(view, content.id) || latest?.replicas.some(replica => replica.backendId === target) ? undefined : latest
  }
  if (!wanting()) return false
  const others = { ...content, replicas: content.replicas.filter(replica => replica.backendId !== target) }
  const source = await readWhole(backends, others, health).catch(() => {
    throw platformError('not-found', 'No other copy of this content can be read.')
  })
  const path = placeOf(library.view(), content.id)
  const place = path ? placeFor(library.view(), target, { ...path, tag: options?.tag }) : undefined
  // An FKN copy is what a link hands out, so it gets a key of its own and never the one that opens the other copies.
  const key = target === FKN_BACKEND ? undefined : content.key
  const stored = await backend.put(source, { key, place })
  await library.sync()
  const latest = wanting()
  if (!latest) {
    await drop(library, backend, content, stored.replica)
    return false
  }
  const { backendId, ...replica } = stored.replica
  const v = stored.key === latest.key ? replica : { ...replica, key: stored.key }
  const clear = options?.clearOmit && latest.omitted?.includes(backendId)
    ? [{ e: 'content', id: content.id, g: 'omit', k: backendId, v: false } as const]
    : []
  await library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }, ...clear])
  // Whoever ended the content before that was stored did not hear of this copy.
  await library.sync()
  if (!isNamed(library.view(), stored.replica)) await drop(library, backend, content, stored.replica)
  return true
}

/** Copies a readable copy to its place and leaves the old one to the removals, in the commit that names the new one. */
export const relocate = async ({ library, backends }: Parts, { content, replica, place }: MisplacedCopy, tag?: string): Promise<void> => {
  const backend = backends().get(replica.backendId)
  if (!backend?.move) return
  const moved = await backend.move(replica, placeFor(library.view(), replica.backendId, { ...place, tag }), content.sha256)
  await library.sync()
  const latest = library.view().contents.get(content.id)?.replicas.find(each => each.backendId === replica.backendId)
  if (latest?.locator !== replica.locator) return drop(library, backend, content, moved)
  const { backendId, ...v } = moved
  await library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }, ...leaveCopy(content, replica)])
  await library.sync()
  if (!isNamed(library.view(), moved)) await drop(library, backend, content, moved)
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
  /** Waits for what another device has under way, by a timer by default. */
  wait?: (ms: number) => Promise<unknown>
  /** Random, and the same each time the app opens on this device, so that a copy tried again gets the name it had. */
  seed?: string
  parallel?: number
  health?: Health
  refreshQuota?: () => void
}): Reconciler => {
  const { parts, now, seed = crypto.randomUUID() } = options
  const { library } = parts
  const schedule = options.schedule ?? timeout
  const wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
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

  const report = (task: Task, error?: unknown) => {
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
    // None of these goes before its deletion is stored, nor before a look after that: another device may have removed it
    // since and stored a new file at its path, or made a file that uses it.
    const tried = ({ contentId }: LeavingCopy) => Number(backoff.has(keyOf({ contentId, backendId })))
    const copies = leavingOn(backendId).sort((a, b) => tried(a) - tried(b)).slice(0, REMOVALS)
    await library.commit([])
    let look = { at: now(), done: library.sync() }
    await look.done
    if (!ready()) return
    const removed: LeavingCopy[] = []
    const failures: unknown[] = []
    const isOut = () => failures.some(error => errorCode(error) === 'unavailable')
    await pool(copies, REMOVERS, async ({ contentId, replica }) => {
      // The name of a readable copy may be that of a new file by now, when another device has removed this one. The first
      // ones go right after the look above.
      const isFirst = removed.length + failures.length === 0
      if ((!replica.encrypted && !isFirst) || now() - look.at >= LOOK_MS) look = { at: now(), done: library.sync() }
      await look.done
      const view = library.view()
      const content = view.contents.get(contentId)
      // Another device may have ended this copy or moved it since the round began, and its name may be that of a new file.
      if (!ready() || isOut() || !leavingContents(view).has(contentId) || !hasCopy(content, replica)) return
      try {
        if (!isTaken(view, replica) && !isGone(content, replica)) await parts.backends().get(backendId)?.remove(replica, content?.sha256)
        removed.push({ contentId, replica })
      } catch (error) {
        holdOff(keyOf({ contentId, backendId }))
        failures.push(error ?? 'failed')
      }
    })
    // A name is free once its content has ended, and a device that still removes the old copy then would remove a new file
    // there. So it is stored first that the copy is gone: after that no device begins to remove it, and a removal under way
    // is over after the wait. A folder on this device has no other device.
    const gone = removed.filter(({ replica }) => !replica.encrypted)
    if (gone.length > 0) {
      await library.commit(gone.map(copy => markGone(copy, true)))
      if (library.view().backends.get(backendId)?.kind !== 'local') await wait(SETTLE_MS)
    }
    // A copy that another device has stored meanwhile keeps its content. Without a connection that cannot be seen.
    await library.sync()
    if (!ready()) return
    const { contents } = library.view()
    await library.commit(removed.flatMap((copy): Draft[] => {
      const { contentId: id } = copy
      const content = contents.get(id)
      // One that another device has moved meanwhile goes from its new place in the next round.
      if (!content || !hasCopy(content, copy.replica)) return []
      if (content.replicas.length === 1) return [{ e: 'content', id, g: 'dead', v: true }]
      return [{ e: 'content', id, g: 'replica', k: backendId, v: null }, ...isGone(content, copy.replica) ? [markGone(copy, false)] : []]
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

  const copies = (): Task[] => {
    const view = library.view()
    const backends = parts.backends()
    // A storage can keep a copy and answer an error all the same. The next try goes over that one, under the same tag.
    const task = (contentId: Id, backendId: string, run: (tag: string) => Promise<unknown>): Task =>
      ({ contentId, backendId, run: () => run(tagOf(`${seed}${keyOf({ contentId, backendId })}`)) })
    return [
      ...missingCopies(view).map(({ content, target }) => task(content.id, target, tag => replicate(parts, content, target, options.health, { tag }))),
      ...misplacedCopies(view, backends).map(copy => task(copy.content.id, copy.replica.backendId, tag => relocate(parts, copy, tag))),
    ].filter(each => backends.has(each.backendId) && !waiting(each))
      // In an order of its own: two devices that go in the same one keep the same pace, and make every copy twice.
      .map(each => ({ each, at: Math.random() })).sort((a, b) => a.at - b.at).map(({ each }) => each)
  }

  /**
   * Of the copies that two devices store in the same moment only the later one is named, and neither has seen the other's.
   * So the one just made is looked at again, and goes when nothing names it by then. That is safe for as long as nobody can
   * have removed it already and stored a new file under its name.
   */
  const recheck = async ({ contentId, backendId }: Task) => {
    const at = now()
    const content = library.view().contents.get(contentId)
    const made = content?.replicas.find(replica => replica.backendId === backendId)
    if (!content || !made) return
    await wait(RECHECK_MS)
    await library.sync()
    const backend = parts.backends().get(backendId)
    if (ready() && backend && now() - at < SETTLE_MS && !isNamed(library.view(), made)) await drop(library, backend, content, made)
  }

  const attempt = async (task: Task) => {
    const key = keyOf(task)
    if (!ready() || waiting(task) || inFlight.has(key)) return
    inFlight.set(key, { contentId: task.contentId, backendId: task.backendId })
    publishActive()
    try {
      await task.run().then(() => report(task), (error: unknown) => report(task, error ?? 'failed'))
    } finally {
      inFlight.delete(key)
      publishActive()
    }
  }

  const work = async () => {
    try {
      while (ready()) {
        const before = library.view()
        // The removals go on beside the copies: neither a long run of these nor a storage that never answers holds up the other.
        const beside: Promise<void>[] = []
        const remove = () => void beside.push(...removals().map(attempt))
        remove()
        await pool(copies(), options.parallel ?? 2, async task => {
          await attempt(task)
          beside.push(recheck(task).catch(() => {}))
          remove()
        })
        await Promise.all(beside)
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
