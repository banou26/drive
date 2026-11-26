import type { Id } from '../domain/types'
import type { UploadJob } from './job'

import { done, openDeviceDb, request } from '../backends/device-db'
import { transition } from './job'

export type StoredJob = { job: UploadJob, handle?: FileSystemFileHandle }

/** Unfinished uploads of one library on this device, so a reload can pick them up. */
export type JobStore = {
  all: () => Promise<StoredJob[]>
  put: (job: StoredJob) => Promise<void>
  remove: (id: Id) => Promise<void>
}

export const createMemoryJobStore = (): JobStore => {
  const jobs = new Map<Id, StoredJob>()
  return {
    all: async () => [...jobs.values()],
    put: async stored => {
      jobs.set(stored.job.id, stored)
    },
    remove: async id => {
      jobs.delete(id)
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
  const write = async (change: (store: IDBObjectStore) => void) => {
    const database = await db()
    if (!database) return false
    const transaction = database.transaction(STORE, 'readwrite')
    change(transaction.objectStore(STORE))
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
      const keep = (value: StoredJob) => write(store => store.put(value, value.job.id))
      // A handle the browser cannot store throws on clone; the job is still worth keeping without it.
      const kept = await keep(stored).catch((error: unknown) => {
        if (!stored.handle) throw error
        return keep({ job: stored.job })
      })
      if (!kept) await fallback.put(stored)
    },
    remove: async id => {
      if (!await write(store => store.delete(id))) await fallback.remove(id)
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
 * The journal's jobs this tab takes over, adopted: its own and those of tabs that are gone, but none `skip` names. A
 * queued one comes with its file when its handle still gives that file, else it needs its file again.
 */
export const takeOver = async (
  journal: JobStore,
  tabId: string,
  alive: (tabId: string) => Promise<boolean>,
  skip: (id: Id) => boolean,
): Promise<Array<StoredJob & { file?: File }>> => {
  const taken: Array<StoredJob & { file?: File }> = []
  for (const { job, handle } of await journal.all()) {
    if (skip(job.id) || (job.owner !== tabId && await alive(job.owner))) continue
    const adopted = transition(job, { type: 'adopt', owner: tabId })
    const file = adopted.phase === 'queued' && handle ? await fileOf(handle, adopted) : null
    const next = adopted.phase === 'queued' && !file ? transition(adopted, { type: 'lost' }) : adopted
    taken.push({ job: next, ...(handle ? { handle } : {}), ...(file ? { file } : {}) })
  }
  return taken
}
