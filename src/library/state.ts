import type { Clock } from '../domain/clock'
import type { Registers } from '../domain/merge'
import type { Covers, Op } from '../domain/ops'
import type { LibraryView } from '../domain/types'
import type { Platform } from '../platform/port'

import { apply } from '../domain/merge'
import { project } from '../domain/view'

export type LibraryStatus = 'loading' | 'ready' | 'signed-out' | 'locked' | 'retired' | 'unsupported' | 'unreachable'

/** The mutable core every part of one library shares. */
export type LibraryState = {
  files: Platform['files']
  now: () => number
  writer: string
  clock: Clock
  registers: Registers
  view: LibraryView
  status: LibraryStatus
  libraryId: string | null
  rootStamp: string | null
  loadedCovers: Covers
  snapshots: Map<string, Covers>
  appliedPaths: Set<string>
  storedSeq: number
  notify: () => void
}

export const absorb = (state: LibraryState, ops: readonly Op[]) => {
  for (const op of ops) state.clock.observe(op.s)
  const next = project(state.view, state.registers, apply(state.registers, ops))
  if (next === state.view) return
  state.view = next
  state.notify()
}

export const setStatus = (state: LibraryState, status: LibraryStatus) => {
  if (state.status === status) return
  state.status = status
  state.notify()
}

export const raiseCovers = (state: LibraryState, covers: Covers) => {
  for (const [writer, seq] of Object.entries(covers)) {
    state.loadedCovers[writer] = Math.max(state.loadedCovers[writer] ?? 0, seq)
  }
}
