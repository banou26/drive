import type { Session } from '../../app/session'
import type { Id } from '../../domain/types'

import { useSyncExternalStore } from 'react'

import { errorCode } from '../../platform/port'

/** How far a running command is, `null` until it says. `paused` while it waits for the account's uploads of the next hour. */
export type Progress = { done: number, total: number, paused?: boolean } | null

type Entry = { work: Promise<unknown>, progress: Progress }

const running = new Map<string, Entry>()
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<string, Progress> = new Map()

const publish = () => {
  snapshot = new Map([...running].map(([key, entry]) => [key, entry.progress]))
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Runs `start` once at a time per `key`, whatever screen started it or is showing it now. */
export const once = (key: string, start: (onProgress: (done: number, total: number, paused?: boolean) => void) => Promise<unknown>): Promise<void> => {
  const current = running.get(key)
  if (current) return current.work.then(() => {})
  const entry: Entry = { work: Promise.resolve(), progress: null }
  entry.work = start((done, total, paused) => {
    entry.progress = { done, total, paused }
    publish()
  }).finally(() => {
    running.delete(key)
    publish()
  })
  running.set(key, entry)
  publish()
  return entry.work.then(() => {})
}

/** Ends a file's share link. */
export const stopSharing = (session: Session, id: Id): Promise<void> => once(id, () => session.stopSharing(id))

/** The keys of the commands running, each with its progress. */
export const useRunning = (): ReadonlyMap<string, Progress> => useSyncExternalStore(subscribe, () => snapshot)

/** What a failure says of the limits of the account, `null` when it is about something else. */
export const limitText = (error: unknown): string | null => {
  if (errorCode(error) === 'rate') return 'Upload limit reached for this hour. Try again later.'
  return errorCode(error) === 'object-cap' ? 'This account holds the maximum number of files.' : null
}

export const stopFailure = (error: unknown): string =>
  errorCode(error) === 'quota' ? 'Not enough storage to stop sharing.' : limitText(error) ?? 'Sharing could not be stopped.'
