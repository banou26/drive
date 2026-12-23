import type { RawStore } from '../raw'

import { rawError } from '../raw'

/** Whether a move still has to be made, by the rules of `RawStore`. */
export const isStillAt = async (sizeOf: RawStore['size'], from: string, to: string, size: number): Promise<boolean> => {
  if (await sizeOf(from) === size) return true
  if (await sizeOf(to) === size) return false
  throw rawError('not-found', `${from} is gone`)
}

/** A move for a store that has none of its own. Cut short it leaves both files, never none. */
export const moveByCopy = ({ size: sizeOf, copy, remove }: Pick<RawStore, 'size' | 'copy' | 'remove'>): RawStore['move'] => async (from, to, size) => {
  if (!await isStillAt(sizeOf, from, to, size)) return
  await copy(from, to, { createOnly: true })
  // Another app can save the file while a large one is copied.
  if (await sizeOf(from) !== size) throw rawError('not-found', `${from} has changed`)
  await remove(from)
}
