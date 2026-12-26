import type { Draft, Op } from '../domain/ops'
import type { LibraryView, Stamp } from '../domain/types'
import type { FileEntry, Platform, PlatformErrorCode } from '../platform/port'
import type { LibraryState, LibraryStatus } from './state'
import type { Listing } from './sync'

import { createClock, msOf, newWriterId } from '../domain/clock'
import { emptyRegisters } from '../domain/merge'
import { entityKey, registerKey } from '../domain/ops'
import { emptyView } from '../domain/view'
import { defaultCompactAfter, maintain } from './compact'
import { createLog } from './log'
import { absorb } from './state'
import { syncOnce } from './sync'
import { isOp, isOps } from './validate'

export type { LibraryStatus } from './state'

/** Same-origin delivery of stored ops between contexts of one library. What arrives is checked like a decoded segment. */
export type Channel = { post: (ops: readonly Op[]) => void, listen: (receive: (message: unknown) => void) => () => void }

/** `tryRun` answers `null` without running when another context holds the lock, and `run` waits for its turn. */
export type Locks = {
  tryRun: <T>(name: string, run: () => Promise<T>) => Promise<T | null>
  run: <T>(name: string, run: () => Promise<T>) => Promise<T>
}

export type Library = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  view: () => LibraryView
  status: () => LibraryStatus
  libraryId: () => string | null
  /** Stamps and applies the drafts at once, and resolves when they, and all committed before them, are stored in the account. */
  commit: (drafts: readonly Draft[]) => Promise<void>
  /** Whether a file, a folder or a content with this id was deleted for good. One that was never seen is not. */
  isDeleted: (id: string) => boolean
  /** When a content was made, by the clock of the device that did, `null` for one that is not known here. */
  madeAt: (contentId: string) => number | null
  /** Whether committed ops are still waiting to be stored. */
  pending: () => boolean
  /** The code of the last rejection of the batch still waiting to be stored, `null` once it is stored. */
  problem: () => PlatformErrorCode | null
  /** Reads what other writers stored. Single flight: a call during a run joins it and one more run follows. */
  sync: (initialList?: () => Promise<FileEntry[] | null>) => Promise<void>
  unlock: () => Promise<void>
  close: () => void
}

export type LibraryOptions = {
  files: Platform['files']
  now?: () => number
  /** For tests. A writer id is never used by two library instances: a reader skips a seq it already covers. */
  writer?: string
  channel?: (libraryId: string) => Channel
  locks?: Locks
  onListing?: (listing: Listing) => void
  /** Milliseconds between a commit and its flush, 250 by default. */
  flushDelay?: number
  /** How many listed segments above the loaded covers trigger compaction, `defaultCompactAfter` by default. */
  compactAfter?: number
}

export const createLibrary = (options: LibraryOptions): Library => {
  const listeners = new Set<() => void>()
  const writer = options.writer ?? newWriterId()
  const state: LibraryState = {
    files: options.files,
    now: options.now ?? Date.now,
    writer,
    clock: createClock(writer),
    registers: emptyRegisters(),
    view: emptyView(),
    status: 'loading',
    libraryId: null,
    rootStamp: null,
    loadedCovers: {},
    snapshots: new Map(),
    appliedPaths: new Set(),
    storedSeq: 0,
    notify: () => {
      for (const listener of listeners) listener()
    },
  }
  let channel: Channel | null = null
  let unlisten: (() => void) | null = null
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let closed = false

  const log = createLog(state, {
    flushDelay: options.flushDelay ?? 250,
    canFlush: () => state.libraryId !== null && state.status !== 'unsupported' && state.status !== 'retired',
    onStored: ops => channel?.post(ops),
  })

  const adopt = (libraryId: string) => {
    if (closed || state.libraryId === libraryId) return
    state.libraryId = libraryId
    unlisten?.()
    channel = options.channel?.(libraryId) ?? null
    unlisten = channel?.listen(message => {
      if (isOps(message)) absorb(state, message)
    }) ?? null
    state.notify()
  }

  /** A copy is taken off right after it was named, not now: one that another device names there by now is not that copy, and stays. */
  const stampOf = (draft: Draft): Stamp => {
    const named = draft.g === 'replica' && draft.v === null ? state.registers.live.get(registerKey(draft)) : undefined
    return named ? `${named.s}0` : state.clock.next(state.now())
  }

  const run = async (initialList?: () => Promise<FileEntry[] | null>) => {
    if (closed) return
    const listing = await syncOnce(state, adopt, { initialList, onListing: options.onListing })
    if (!listing || closed) return
    log.kick()
    // A snapshot holds every op in memory, so one written with an unstored batch would publish an edit that may never be stored.
    const maintenance = () =>
      maintain(state, listing, log.pending() ? Infinity : options.compactAfter ?? defaultCompactAfter(state, listing)).catch(() => {})
    if (options.locks) await options.locks.tryRun(`drive:maintain:${state.libraryId}`, maintenance)
    else await maintenance()
  }

  const sync = (initialList?: () => Promise<FileEntry[] | null>): Promise<void> => {
    if (!running) {
      running = run(initialList).finally(() => {
        running = null
      })
      return running
    }
    queued ??= running.then(() => {
      queued = null
      return sync()
    })
    return queued
  }

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    view: () => state.view,
    status: () => state.status,
    libraryId: () => state.libraryId,
    commit: drafts => {
      if (closed) return Promise.reject(new Error('The library is closed.'))
      const ops = drafts.map(draft => ({ ...draft, s: stampOf(draft) }) as Op)
      if (!ops.every(isOp)) return Promise.reject(new Error('A draft does not form a valid op.'))
      const stored = log.push(ops)
      absorb(state, ops)
      return stored
    },
    isDeleted: id => (['file', 'folder', 'content'] as const).some(e => state.registers.dead.has(entityKey({ e, id }))),
    madeAt: id => {
      const made = state.registers.live.get(registerKey({ e: 'content', id, g: 'blob' }))
      return made ? msOf(made.s) : null
    },
    pending: log.pending,
    problem: log.problem,
    sync,
    unlock: async () => {
      if (await state.files.unlock()) await sync()
    },
    close: () => {
      closed = true
      log.close()
      unlisten?.()
      listeners.clear()
    },
  }
}
