import type { Session } from '../../app/session'
import type { Id, LibraryView, Share } from '../../domain/types'
import type { Progress } from './stopping'

import { errorCode } from '../../platform/port'
import { itemsText } from '../shared/format'
import { once } from './stopping'

/** A folder's or an album's link as the dialog shows it: none, one that opens, or one being stopped. */
export type LinkState = { live: Share } | { ending: Share } | null

export const linkState = (view: LibraryView, kind: Share['kind'], target: Id): LinkState => {
  const shares = [...view.shares.values()].filter(share => share.kind === kind && share.target === target)
  const live = shares.find(share => !share.ending)
  if (live) return { live }
  const ending = shares.find(share => share.ending)
  return ending ? { ending } : null
}

export const makeKey = (kind: Share['kind'], target: Id): string => `make:${kind}:${target}`

export const endKey = (id: Id): string => `end:${id}`

export const makeLink = (session: Session, kind: Share['kind'], target: Id): Promise<void> =>
  once(makeKey(kind, target), onProgress => session.shares.create(kind, target, onProgress))

export const endLink = (session: Session, id: Id): Promise<void> => once(endKey(id), onProgress => session.shares.end(id, onProgress))

/**
 * How far a link is from being gone: this tab is stopping it (`busy`, with its progress once known), it is ending with
 * no one here working on it (`retry`), or it is live and nothing is running (`null`).
 */
export type Ending = { busy: Progress } | 'retry' | null

export const endingOf = (share: Share, running: ReadonlyMap<string, Progress>): Ending => {
  const key = endKey(share.id)
  if (running.has(key)) return { busy: running.get(key) ?? null }
  return share.ending ? 'retry' : null
}

export const stoppingText = (progress: Progress): string => (progress ? `Stopping ${progress.done} of ${progress.total}` : 'Stopping')

/** What a link's row in the Shared section shows in place of a size, and which of its menu or "Try again" it offers. */
export const linkRow = (share: Share, running: ReadonlyMap<string, Progress>): { text: string, action: 'menu' | 'retry' | null } => {
  const ending = endingOf(share, running)
  if (ending === null) return { text: itemsText(share.count), action: 'menu' }
  return ending === 'retry' ? { text: 'Stopping', action: 'retry' } : { text: stoppingText(ending.busy), action: null }
}

export const endFailure = (error: unknown): string =>
  errorCode(error) === 'quota' ? 'Not enough storage to finish stopping.' : 'Stopping could not finish.'

const SENTENCE = /^[A-Z][^.!?\n]{0,100}[.!?]$/

export const makeFailure = (error: unknown): string => {
  if (errorCode(error) === 'quota') return 'Not enough storage to share.'
  return error instanceof Error && SENTENCE.test(error.message) ? error.message : 'The link could not be made.'
}
