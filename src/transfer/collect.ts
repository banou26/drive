import type { Backend } from '../backends/port'
import type { JobStore } from './journal'
import type { Parts } from './purge'

import { FKN_BACKEND } from '../domain/types'
import { pool } from '../library/sync'

// A device can hold a stored copy in an unsent batch for as long as it is offline, and only its own journal names it.
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const REMOVERS = 5

/**
 * Removes the copies nothing references on FKN and on every encrypted backend: ready, a week old, named by no replica
 * in the view, by no stored job in the journal and by no link that is not ending or its list. Readable backends are never listed,
 * since their folders hold other files. Answers 0 without looking unless the library is ready with nothing waiting to
 * be stored, because only then does the view hold every reference this device knows of.
 */
export const collect = async (parts: Parts & { journal: JobStore }, now: number): Promise<number> => {
  const { library } = parts
  const settled = () => library.status() === 'ready' && !library.pending()
  if (!settled()) return 0
  const view = library.view()
  const owned = [...parts.backends()].filter(([id]) => id === FKN_BACKEND || view.backends.get(id)?.encrypted)
  if (owned.length === 0) return 0
  const jobs = await parts.journal.all()
  let removed = 0
  const sweep = async ([id, backend]: [string, Backend]) => {
    const copies = await backend.list()
    if (!settled()) return
    const kept = new Set<string>()
    for (const content of library.view().contents.values()) {
      for (const replica of content.replicas) if (replica.backendId === id) kept.add(replica.locator)
    }
    for (const { job } of jobs) if (job.stored?.replica.backendId === id) kept.add(job.stored.replica.locator)
    for (const share of library.view().shares.values()) {
      if (id !== FKN_BACKEND || share.ending) continue
      for (const ref of [share.manifest, share.pack]) if (ref) kept.add(ref.locator)
      for (const [, locator] of share.exposed) kept.add(locator)
    }
    const unused = copies.filter(copy => copy.ready && now - copy.created >= MIN_AGE_MS && !kept.has(copy.locator))
    await pool(unused, REMOVERS, copy =>
      backend.remove({ backendId: id, locator: copy.locator, encrypted: true, storedSize: 0 }).then(
        () => {
          removed++
        },
        () => {},
      ))
  }
  for (const each of owned) await sweep(each).catch(() => {})
  return removed
}
