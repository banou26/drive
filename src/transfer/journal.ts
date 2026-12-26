import type { Id } from '../domain/types'
import type { UploadJob } from './job'
import type { Facts } from './plan'

import { done, openDeviceDb, request } from '../backends/device-db'
import { transition } from './job'

/** `facts` are what the upload learned about its file, once it did. */
export type StoredJob = { job: UploadJob, handle?: FileSystemFileHandle, facts?: Facts }

/** Unfinished uploads of one library on this device, so a reload can pick them up. A list is written in one transaction. */
export type JobStore = {
  all: () => Promise<StoredJob[]>
  put: (jobs: readonly StoredJob[]) => Promise<void>
  remove: (ids: readonly Id[]) => Promise<void>
}

export const createMemoryJobStore = (): JobStore => {
  const jobs = new Map<Id, StoredJob>()
  return {
    all: async () => [...jobs.values()],
    put: async stored => {
      for (const each of stored) jobs.set(each.job.id, each)
    },
    remove: async ids => {
      for (const id of ids) jobs.delete(id)
    },
  }
}

const STORE = 'jobs'

/**
 * Unfinished uploads in the device database, see `openDeviceDb`. They hold file names, which the privacy page names.
 * Falls back to memory when the database cannot be opened.
 */
export const createIdbJobStore = (libraryId: string, factory: IDBFactory | undefined = globalThis.indexedDB): JobStore => {
  let opened: Promise<IDBDatabase | null> | null = null
  const fallback = createMemoryJobStore()
  const db = () => {
    opened ??= openDeviceDb(libraryId, factory)
    return opened
  }
  const write = async <T>(items: readonly T[], change: (store: IDBObjectStore, item: T) => void) => {
    const database = await db()
    if (!database) return false
    if (items.length === 0) return true
    const transaction = database.transaction(STORE, 'readwrite')
    const store = transaction.objectStore(STORE)
    for (const item of items) change(store, item)
    // The browser drops a transaction that is not committed yet when the page goes away.
    transaction.commit()
    await done(transaction)
    return true
  }
  return {
    all: async () => {
      const database = await db()
      if (!database) return fallback.all()
      return request(database.transaction(STORE, 'readonly').objectStore(STORE).getAll() as IDBRequest<StoredJob[]>)
    },
    put: async stored => {
      const kept = await write(stored, (store, each) => {
        // A handle the browser cannot store throws on clone; the job is still worth keeping without it.
        try {
          store.put(each, each.job.id)
        } catch {
          store.put({ ...each, handle: undefined }, each.job.id)
        }
      })
      if (!kept) await fallback.put(stored)
    },
    remove: async ids => {
      if (!await write(ids, (store, id) => store.delete(id))) await fallback.remove(ids)
    },
  }
}

type Permissioned = { queryPermission?: (descriptor: { mode: 'read' }) => Promise<PermissionState> }

/** The handle's file when reading it is already granted and it is still the file the job was made from. */
export const fileOf = async (handle: FileSystemFileHandle, job: UploadJob): Promise<File | null> => {
  try {
    if (await (handle as Permissioned).queryPermission?.({ mode: 'read' }) !== 'granted') return null
    const file = await handle.getFile()
    return file.size === job.size && file.lastModified === job.modifiedAt ? file : null
  } catch {
    return null
  }
}

/**
 * The journal's jobs this tab takes over, adopted and written back: its own and those of tabs that are gone, but none
 * `skip` names. A queued one comes with its file when its handle still gives that file, else it needs its file again,
 * unless it is an import.
 */
export const takeOver = async (
  journal: JobStore,
  tabId: string,
  alive: (tabId: string) => Promise<boolean>,
  skip: (job: UploadJob) => boolean,
): Promise<Array<StoredJob & { file: File | null }>> => {
  const taken: Array<StoredJob & { file: File | null }> = []
  const living = new Map([[tabId, false]])
  for (const { job, handle, facts } of await journal.all()) {
    if (skip(job)) continue
    if (!living.has(job.owner)) living.set(job.owner, await alive(job.owner))
    if (living.get(job.owner)) continue
    const adopted = transition(job, { type: 'adopt', owner: tabId })
    if (adopted === job) continue
    const file = adopted.phase === 'queued' && handle ? await fileOf(handle, adopted) : null
    const next = adopted.phase === 'queued' && !file ? transition(adopted, { type: 'lost' }) : adopted
    taken.push({ job: next, handle, facts, file })
  }
  await journal.put(taken.map(({ job, handle, facts }) => ({ job, handle, facts }))).catch(() => {})
  return taken
}
