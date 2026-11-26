import type { JobStore } from './journal'
import type { Parts } from './purge'

import { FKN_BACKEND } from '../domain/types'
import { pool } from '../library/sync'

// A device can hold a stored copy in an unsent batch for as long as it is offline, and only its own journal names it.
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const REMOVERS = 5

/**
 * Removes the FKN copies nothing references: ready, a week old, named by no replica in the view and by no stored job in
 * the journal. Answers 0 without looking unless the library is ready with nothing waiting to be stored, because only
 * then does the view hold every reference this device knows of.
 */
export const collect = async (parts: Parts & { journal: JobStore }, now: number): Promise<number> => {
  const { library } = parts
  const backend = parts.backends.get(FKN_BACKEND)
  const settled = () => library.status() === 'ready' && !library.pending()
  if (!backend || !settled()) return 0
  const copies = await backend.list()
  const jobs = await parts.journal.all()
  if (!settled()) return 0
  const kept = new Set<string>()
  for (const content of library.view().contents.values()) {
    for (const replica of content.replicas) if (replica.backendId === FKN_BACKEND) kept.add(replica.locator)
  }
  for (const { job } of jobs) if (job.stored) kept.add(job.stored.replica.locator)
  const unused = copies.filter(copy => copy.ready && now - copy.created >= MIN_AGE_MS && !kept.has(copy.locator))
  let removed = 0
  await pool(unused, REMOVERS, copy =>
    backend.remove({ backendId: FKN_BACKEND, locator: copy.locator, encrypted: true, storedSize: 0 }).then(
      () => {
        removed++
      },
      () => {},
    ))
  return removed
}
