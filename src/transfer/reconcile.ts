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
  hasCopy, isGone, isLeavingCopy, isNamed, isPassed, isPassing, isTaken, leaveCopy, leavingCopies, liveContents, markGone, misplacedCopies, missingCopies,
  pass, passedContents, placeFor, placeOf, targetsOf, withHeld,
} from './policy'
import { withdraw } from './purge'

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
  await backend.remove(replica, content.sha256).catch((error: unknown) => {
    // A folder on this device answers so when the copy is gone, and would in every later pass.
    if (errorCode(error) !== 'not-found') return library.commit(leaveCopy(content, replica))
  })
}

/** A storage can keep a copy of `what` and answer an error all the same. The next try from this device goes over that one, under the same tag. */
export const tagFor = ({ seed }: Parts, what: string, backendId: string): string | undefined =>
  (seed === undefined ? undefined : tagOf(`${seed}${what}\0${backendId}`))

/**
 * Stores `drafts`, which name a copy just made, and looks at the library once more: whoever ended the content before did
 * not hear of the copy. It is dropped when nothing names it, but not after a sleep, when it can be removed and its name
 * that of a new file. Answers the copy while it may be looked at again.
 */
const announce = async (parts: Parts, backend: Backend, content: Content, made: Replica, drafts: readonly Draft[]): Promise<Replica | null> => {
  const { library, now = Date.now } = parts
  const at = now()
  await library.commit(drafts)
  await library.sync()
  if (now() - at >= SETTLE_MS) return null
  if (isNamed(library.view(), made)) return made
  await drop(library, backend, content, made)
  return null
}

/**
 * Copies a content to `target` from its other copies, as long as it is live and has none there. Once the copy is made
 * that is looked at again: the replica is stored, or the copy is removed. Answers the one that was stored. `clearOmit`
 * switches the storage on for the content, which is all there is to do where it has a copy.
 */
export const replicate = async (
  parts: Parts,
  content: Content,
  target: string,
  health?: Health,
  options?: { clearOmit?: boolean },
): Promise<Replica | null> => {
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
  const known = library.view().contents.get(content.id)
  if (options?.clearOmit && known?.omitted?.includes(target) && known.replicas.some(replica => replica.backendId === target)) {
    await library.commit([{ e: 'content', id: content.id, g: 'omit', k: target, v: false }])
  }
  if (!wanting()) return null
  const others = withHeld(library.view(), { ...content, replicas: content.replicas.filter(replica => replica.backendId !== target) })
  const { size, whole } = await readWhole(backends, others, health).catch(() => {
    throw platformError('not-found', 'No other copy of this content can be read.')
  })
  const path = placeOf(library.view(), content.id)
  const tag = tagFor(parts, content.id, target)
  const place = path ? placeFor(library.view(), target, { ...path, tag }) : undefined
  // An FKN copy is what a link hands out, so it gets a key of its own and never the one that opens the other copies.
  const key = target === FKN_BACKEND ? undefined : content.key
  const stored = await backend.put({ size, stream: whole() }, { key, place })
  await library.sync()
  const latest = wanting()
  if (!latest) {
    await drop(library, backend, content, stored.replica)
    return null
  }
  const { backendId, ...replica } = stored.replica
  const v = stored.key === latest.key ? replica : { ...replica, key: stored.key }
  const clear = options?.clearOmit && latest.omitted?.includes(backendId)
    ? [{ e: 'content', id: content.id, g: 'omit', k: backendId, v: false } as const]
    : []
  return announce(parts, backend, content, stored.replica, [{ e: 'content', id: content.id, g: 'replica', k: backendId, v }, ...clear])
}

/** Copies a readable copy to its place and leaves the old one to the removals, in the commit that names the new one. Answers that. */
export const relocate = async (parts: Parts, { content, replica, place }: MisplacedCopy): Promise<Replica | null> => {
  const { library } = parts
  const backend = parts.backends().get(replica.backendId)
  if (!backend?.move) return null
  const tag = tagFor(parts, content.id, replica.backendId)
  const moved = await backend.move(replica, placeFor(library.view(), replica.backendId, { ...place, tag }), content.sha256)
  await library.sync()
  const latest = library.view().contents.get(content.id)?.replicas.find(each => each.backendId === replica.backendId)
  if (latest?.locator === replica.locator) {
    const { backendId, ...v } = moved
    return announce(parts, backend, content, moved, [
      { e: 'content', id: content.id, g: 'replica', k: backendId, v },
      ...leaveCopy(content, replica),
      ...(isPassing(content, backendId) ? [pass(content.id, backendId, false)] : []),
    ])
  }
  await drop(library, backend, content, moved)
  return null
}

/** `contentId` is empty for one that is not about a single content. It answers the copy it made, if any. */
type Task = { contentId: string, backendId: string, run: () => Promise<Replica | null> }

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
  parallel?: number
  health?: Health
  refreshQuota?: () => void
}): Reconciler => {
  const { parts, now } = options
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
      if (!ready() || isOut() || !isLeavingCopy(view, { contentId, replica }) || !hasCopy(content, replica)) return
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
      .map(backendId => ({ contentId: '', backendId, run: () => erase(backendId).then(() => null) }))
      .filter(task => parts.backends().has(task.backendId) && !inFlight.has(keyOf(task)) && !waiting(task) && leavingOn(task.backendId).length > 0)

  const copies = (): Task[] => {
    const view = library.view()
    const backends = parts.backends()
    return [
      ...missingCopies(view).map(({ content, target }): Task => ({
        contentId: content.id,
        backendId: target,
        run: () => replicate(parts, content, target, options.health, { clearOmit: content.omitted?.includes(target) }),
      })),
      ...misplacedCopies(view, backends).map((copy): Task => ({ contentId: copy.content.id, backendId: copy.replica.backendId, run: () => relocate(parts, copy) })),
    ].filter(each => backends.has(each.backendId) && !waiting(each))
      // In an order of its own: two devices that go in the same one keep the same pace, and make every copy twice.
      .map(each => ({ each, at: Math.random() })).sort((a, b) => a.at - b.at).map(({ each }) => each)
  }

  /**
   * Of the copies that two devices store in the same moment only the later one is named, and neither has seen the other's.
   * So the one just made is looked at again, and goes when nothing names it by then. That is safe for as long as nobody can
   * have removed it already and stored a new file under its name, which takes `SETTLE_MS`, so it is not done after a slow look.
   */
  const recheck = async ({ contentId, backendId }: Task, made: Replica) => {
    const at = now()
    const content = library.view().contents.get(contentId)
    await wait(RECHECK_MS)
    await library.sync()
    const backend = parts.backends().get(backendId)
    if (ready() && content && backend && now() - at < RECHECK_MS + LOOK_MS && !isNamed(library.view(), made)) await drop(library, backend, content, made)
  }

  /** Answers the copy it made, if any. */
  const attempt = async (task: Task): Promise<Replica | null> => {
    const key = keyOf(task)
    if (!ready() || waiting(task) || inFlight.has(key)) return null
    inFlight.set(key, { contentId: task.contentId, backendId: task.backendId })
    publishActive()
    try {
      const made = await task.run()
      report(task)
      return made
    } catch (error) {
      report(task, error ?? 'failed')
      return null
    } finally {
      inFlight.delete(key)
      publishActive()
    }
  }

  /** Those of `ids` whose other copies are really there. The one on `backendId` can be a person's own file, and the last one there is. */
  const arrivedOf = async (backendId: string, ids: readonly Id[]): Promise<Id[]> => {
    const arrived: Id[] = []
    await pool(ids, REMOVERS, async id => {
      const { replicas = [] } = library.view().contents.get(id) ?? {}
      const looks = replicas.filter(replica => replica.backendId !== backendId)
        .map(async replica => parts.backends().get(replica.backendId)?.isThere?.(replica))
      if (!(await Promise.all(looks).catch(() => [false])).includes(false)) arrived.push(id)
    })
    return arrived
  }

  const work = async () => {
    try {
      while (ready()) {
        const before = library.view()
        for (const [backendId, ids] of passedContents(before)) {
          const arrived = await arrivedOf(backendId, ids.slice(0, REMOVALS))
          if (arrived.length > 0) await withdraw(parts, backendId, arrived, { isDone: (view, content) => isPassed(view, content, backendId) })
        }
        // The removals go on beside the copies: neither a long run of these nor a storage that never answers holds up the other.
        const beside: Promise<unknown>[] = []
        const remove = () => void beside.push(...removals().map(attempt))
        remove()
        await pool(copies(), options.parallel ?? 2, async task => {
          const made = await attempt(task)
          if (made) beside.push(recheck(task, made).catch(() => {}))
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
