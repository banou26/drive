import type { Op } from '../domain/ops'
import type { PlatformErrorCode } from '../platform/port'
import type { LibraryState } from './state'

import { FORMAT_VERSION, segmentPath } from '../domain/ops'
import { errorCode } from '../platform/port'
import { encodeSegment } from './codec'
import { setStatus } from './state'

const RETRY_FIRST = 1_000
const RETRY_LAST = 60_000

type Waiter = { resolve: () => void, reject: (error: unknown) => void }
type Batch = { ops: Op[], waiters: Waiter[] }
type Flight = Batch & { seq: number, bytes: Promise<Uint8Array> }

export type Log = {
  /** Queues stamped ops for the next segment and resolves once it is stored, or for no ops once all that wait are. */
  push: (ops: Op[]) => Promise<void>
  /** Whether pushed ops wait to be stored. */
  pending: () => boolean
  /** The code of the last rejection of the batch still waiting to be stored, `null` once it is. */
  problem: () => PlatformErrorCode | null
  /** Flushes now, cutting short a pending debounce or backoff. */
  kick: () => void
  /** Stops the timers and rejects every waiting push. */
  close: () => void
}

export const createLog = (
  state: LibraryState,
  options: { flushDelay: number, canFlush: () => boolean, onStored: (ops: Op[]) => void },
): Log => {
  let queued: Batch = { ops: [], waiters: [] }
  let flight: Flight | null = null
  let writing = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let backoff = RETRY_FIRST
  let problem: PlatformErrorCode | null = null
  let closed = false

  const setProblem = (code: PlatformErrorCode | null) => {
    if (problem === code) return
    problem = code
    state.notify()
  }

  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const schedule = (delay: number) => {
    if (timer || closed) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, delay)
  }

  // A segment that failed is retried with its exact bytes at its seq: a reader may already hold the first attempt.
  const flush = async () => {
    if (closed || writing || !options.canFlush()) return
    if (!flight) {
      if (queued.ops.length === 0) return
      const { ops, waiters } = queued
      flight = { ops, waiters, seq: state.storedSeq + 1, bytes: encodeSegment({ v: FORMAT_VERSION, ops }) }
      queued = { ops: [], waiters: [] }
    }
    const batch = flight
    writing = true
    try {
      await state.files.write(segmentPath(state.writer, batch.seq), await batch.bytes)
    } catch (error) {
      writing = false
      const code = errorCode(error)
      if (code === 'locked') setStatus(state, 'locked')
      if (code === 'not-connected') setStatus(state, 'signed-out')
      setProblem(code ?? 'unavailable')
      schedule(backoff)
      backoff = Math.min(backoff * 2, RETRY_LAST)
      return
    }
    writing = false
    state.storedSeq = batch.seq
    flight = null
    backoff = RETRY_FIRST
    problem = null
    state.notify()
    if (closed) return
    for (const waiter of batch.waiters) waiter.resolve()
    options.onStored(batch.ops)
    if (queued.ops.length > 0) void flush()
  }

  return {
    push: ops =>
      new Promise<void>((resolve, reject) => {
        if (closed) return reject(new Error('The library is closed.'))
        for (const op of ops) queued.ops.push(op)
        const last = queued.ops.length > 0 ? queued : flight
        if (!last) return resolve()
        last.waiters.push({ resolve, reject })
        schedule(options.flushDelay)
      }),
    pending: () => flight !== null || queued.ops.length > 0,
    problem: () => problem,
    kick: () => {
      clear()
      void flush()
    },
    close: () => {
      closed = true
      clear()
      const error = new Error('The library is closed.')
      for (const waiter of [...(flight?.waiters ?? []), ...queued.waiters]) waiter.reject(error)
      flight = null
      queued = { ops: [], waiters: [] }
    },
  }
}
