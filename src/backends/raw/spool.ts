import type { Data } from './http'

import { rawError } from '../raw'

/** A folder among the files that a browser keeps for this site, and the lock that every tab with a file in it shares. */
const SPOOL = 'drive-spool'

/** `null` where a page cannot write one, as in a private window of Firefox or in Safari before 26. */
const newFile = async () => {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(SPOOL, { create: true })
    const name = crypto.randomUUID()
    const handle = await folder.getFileHandle(name, { create: true })
    return { handle, writable: await handle.createWritable(), remove: () => folder.removeEntry(name).catch(() => {}) }
  } catch {
    return null
  }
}

/**
 * Writes a stream to a file on the disk and runs `use` with it, which a browser reads piece by piece while it sends it.
 * The file is gone after. Answers `false`, with nothing read of the stream, where a page cannot write files.
 */
export const throughDisk = ({ size, stream }: Exclude<Data, Blob>, use: (file: File) => Promise<void>, signal?: AbortSignal): Promise<boolean> =>
  navigator.locks.request(SPOOL, { mode: 'shared' }, async () => {
    const made = await newFile()
    if (!made) return false
    try {
      await stream.pipeTo(made.writable, { signal })
      const file = await made.handle.getFile()
      if (file.size !== size) throw rawError('unavailable', `The stream has ${file.size} bytes instead of ${size}`)
      await use(file)
      return true
    } finally {
      await made.remove()
    }
  })

/** Removes what a tab or a browser that ended in the middle has left there, unless a tab has a file there now. */
export const clearSpool = async (): Promise<void> => {
  try {
    await navigator.locks.request(SPOOL, { ifAvailable: true }, async lock => {
      if (lock) await (await navigator.storage.getDirectory()).removeEntry(SPOOL, { recursive: true })
    })
  } catch {}
}
