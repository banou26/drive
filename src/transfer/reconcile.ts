import type { Health } from '../backends/open'
import type { Content, Id, LibraryView } from '../domain/types'
import type { Locks } from '../library/library'
import type { PlatformErrorCode } from '../platform/port'
import type { MisplacedCopy } from './policy'
import type { Parts } from './purge'

import { openContent } from '../backends/open'
import { isPack } from '../domain/photos'
import { FKN_BACKEND } from '../domain/types'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import { liveContents, misplacedCopies, missingCopies, placeOf, targetsOf } from './policy'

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
const BACKEND_CODES: ReadonlySet<string> = new Set(['denied', 'unavailable'])

const timeout: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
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
  const place = placeOf(parts.library.view(), content.id) ?? undefined
  // An FKN copy is what a link hands out, so it gets a key of its own and never the one that opens the other copies.
  const key = target === FKN_BACKEND ? undefined : content.key
  const stored = await backend.put({ size: source.size, stream: source.read(0, source.size) }, { key, place })
  const view = parts.library.view()
  const latest = view.contents.get(content.id)
  const gone = target !== FKN_BACKEND && !view.backends.has(target)
  const excluded = !options?.clearOmit && (latest?.omitted?.includes(target) ?? false)
  if (gone || excluded || !latest || !placeOf(view, content.id) || latest.replicas.some(replica => replica.backendId === target)) {
    await backend.remove(stored.replica).catch(() => {})
    return false
  }
  const { backendId, ...replica } = stored.replica
  const v = stored.key === latest.key ? replica : { ...replica, key: stored.key }
  const clear = options?.clearOmit && latest.omitted?.includes(backendId)
    ? [{ e: 'content', id: content.id, g: 'omit', k: backendId, v: false } as const]
    : []
  await parts.library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }, ...clear])
  return true
}

/** Moves a readable copy to its place. The new locator is stored before the old copy is removed. */
export const relocate = async (parts: Parts, { content, replica, place }: MisplacedCopy): Promise<void> => {
  const backend = parts.backends().get(replica.backendId)
  if (!backend?.move) return
  const moved = await backend.move(replica, place)
  if (moved.locator === replica.locator) return
  const latest = parts.library.view().contents.get(content.id)?.replicas.find(each => each.backendId === replica.backendId)
  if (latest?.locator !== replica.locator) {
    if (latest?.locator !== moved.locator) await backend.remove(moved).catch(() => {})
    return
  }
  const { backendId, ...v } = moved
  await parts.library.commit([{ e: 'content', id: content.id, g: 'replica', k: backendId, v }])
  await backend.remove(replica).catch(() => {})
}

type Task = { contentId: string, backendId: string, run: () => Promise<unknown> }

/** Makes the stored copies match `targetsOf` and `placeOf` in the background. Its work is derived from the view alone. */
export const createReconciler = (options: {
  parts: Parts
  locks?: Locks
  now: () => number
  schedule?: Schedule
  parallel?: number
  health?: Health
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
  const keyOf = (task: Task) => `${task.contentId}\0${task.backendId}`
  const waiting = (task: Task) =>
    (backoff.get(keyOf(task))?.until ?? 0) > now() || (failing.get(task.backendId)?.until ?? 0) > now()

  const settle = (task: Task, error?: unknown) => {
    if (error === undefined) {
      backoff.delete(keyOf(task))
      if (failing.delete(task.backendId)) publish()
      return
    }
    const delay = Math.min(MAX_BACKOFF_MS, 2 * (backoff.get(keyOf(task))?.delay ?? BACKOFF_MS / 2))
    backoff.set(keyOf(task), { until: now() + delay, delay })
    const code = errorCode(error)
    if (code && BACKEND_CODES.has(code)) {
      const prev = failing.get(task.backendId)?.error
      failing.set(task.backendId, { error: code, until: now() + SKIP_MS })
      if (prev !== code) publish()
    }
  }

  const tasks = (): Task[] => {
    const view = library.view()
    const backends = parts.backends()
    return [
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
        await pool(batch, options.parallel ?? 2, async task => {
          if (!ready() || waiting(task)) return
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
        if (library.view() === before) return
      }
    } finally {
      if (inFlight.size > 0) {
        inFlight.clear()
        publishActive()
      }
    }
  }

  const run = async () => {
    const id = library.libraryId()
    if (id === null || !ready()) return
    if (options.locks) await options.locks.tryRun(`drive:reconcile:${id}`, work)
    else await work()
  }

  const fire = () => {
    timer = null
    start()
  }

  const wakeForBackoff = () => {
    const at = Math.min(...[...backoff.values(), ...failing.values()].map(each => each.until).filter(until => until > now()))
    if (!closed && !timer && Number.isFinite(at)) timer = schedule(fire, at - now())
  }

  const start = () => {
    if (closed) return
    if (current) {
      again = true
      return
    }
    current = run().catch(() => {}).finally(() => {
      current = null
      if (again) {
        again = false
        start()
      } else {
        wakeForBackoff()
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
