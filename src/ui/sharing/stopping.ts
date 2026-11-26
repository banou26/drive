import type { Session } from '../../app/session'
import type { Id } from '../../domain/types'

import { useSyncExternalStore } from 'react'

import { errorCode } from '../../platform/port'

const running = new Map<Id, Promise<void>>()
const listeners = new Set<() => void>()
let snapshot: ReadonlySet<Id> = new Set()

const publish = () => {
  snapshot = new Set(running.keys())
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Ends a file's share link, once at a time per file, whatever screen started it or is showing it now. */
export const stopSharing = (session: Session, id: Id): Promise<void> => {
  const current = running.get(id)
  if (current) return current
  const work = session.stopSharing(id).finally(() => {
    running.delete(id)
    publish()
  })
  running.set(id, work)
  publish()
  return work
}

export const useStopping = (): ReadonlySet<Id> => useSyncExternalStore(subscribe, () => snapshot)

export const stopFailure = (error: unknown): string =>
  errorCode(error) === 'quota' ? 'Not enough storage to stop sharing.' : 'Sharing could not be stopped.'
