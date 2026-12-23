import type { App } from '../app/follow'
import type { Backend } from '../backends/port'
import type { Id, LibraryView } from '../domain/types'
import type { Library, LibraryStatus } from '../library/library'
import type { AccountInfo } from '../platform/port'
import type { Access, DriveFiles, FileToSave, SaveOptions, SaveRefusal } from './contract'

import { createApps } from '../app/apps'
import { APPS } from '../domain/apps'
import { isTime } from '../domain/clock'
import { isTrashed } from '../domain/tree'
import { isFile } from '../domain/types'
import { errorCode } from '../platform/port'
import { isKept, saveFile } from '../transfer/save'

export const DRIVE_FILES = 'drive-files@1'

/** A signed-in account's library, and FKN storage with the bytes that still fit on it: no other is within reach outside Drive's own page. */
export type Files = { account: AccountInfo, library: Library, fkn: Backend, room: () => Promise<number>, close: () => void }

const SITE = 'https://drive.fkn.app'
const STORE_MS = 5_000
const PARALLEL = 3

type State = Access['state']

const WAYS: Record<LibraryStatus, State | null> = {
  ready: null,
  'signed-out': 'signed-out',
  locked: 'locked',
  loading: 'unavailable',
  retired: 'unavailable',
  unsupported: 'unavailable',
  unreachable: 'unavailable',
}

const REFUSALS: Partial<Record<string, SaveRefusal>> = { quota: 'full', 'object-cap': 'full', 'too-large': 'too-large' }

export type Asker = { id: Id, name: string }

const APP = 'fkn:app:'

/** The app FKN's broker proved on a connection, `null` when it proved none or Drive does not know it. */
export const askerOf = (info: { brokered: boolean, package: string | null }): Asker | null => {
  const id = info.brokered === true && info.package?.startsWith(APP) ? info.package.slice(APP.length) : ''
  const name = APPS.get(id)
  return name === undefined ? null : { id, name }
}

/** Lets `free` run at once, the others in the order they came. One that is stopped while it waits never runs. */
const turns = (free: number) => {
  const waiting: Array<() => void> = []
  return async <T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted()
    if (free > 0) free--
    else {
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          waiting.splice(waiting.indexOf(start), 1)
          reject(signal?.reason as Error)
        }
        const start = () => {
          signal?.removeEventListener('abort', stop)
          resolve()
        }
        waiting.push(start)
        signal?.addEventListener('abort', stop, { once: true })
      })
    }
    try {
      return await run()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}

const inTurn = turns(PARALLEL)

const fateOf = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  if (!node || (isFile(node) && !isKept(view, node))) return 'gone'
  return isTrashed(view, id) ? 'trash' : 'there'
}

/** Never names the folder a file is in: the person may have moved it to one the app knows nothing of. */
const addressOf = (view: LibraryView, id: Id): string | null => {
  const node = view.nodes.get(id)
  return node && fateOf(view, id) !== 'gone' ? `${SITE}/files${isFile(node) ? '?item=' : '/'}${id}` : null
}

const isFileToSave = (file: FileToSave) =>
  typeof file?.path === 'string' && Number.isSafeInteger(file.size) && file.size >= 0
  && isTime(file.modifiedAt) && typeof file.read === 'function'

/**
 * What an app is answered on its connection. `question` draws Drive's question and answers whether the person said yes.
 * Each call looks at the library as it is stored now, so a yes taken back on another device counts at once.
 */
export const filesFor = (app: App<Files>, asker: Asker, options: {
  question: (name: string) => Promise<boolean>
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}): DriveFiles => {
  const now = options.now ?? Date.now

  /** The account's files once they are read, or what is in the way. */
  const open = async (): Promise<Files | State> => {
    await app.sync()
    const { phase, session } = app.state()
    if (session) return WAYS[session.library.status()] ?? session
    return phase === 'signed-out' ? phase : 'unavailable'
  }

  const access = async (): Promise<Access> => {
    const files = await open()
    if (typeof files === 'string') return { state: files }
    if (!files.library.view().apps.has(asker.id)) return { state: 'ask' }
    const room = await files.room().catch(() => undefined)
    return { state: 'allowed', ...(room === undefined ? {} : { room }) }
  }

  /** The view of a library the app may ask about. */
  const seen = async () => {
    const files = await open()
    const view = typeof files === 'string' ? null : files.library.view()
    return view?.apps.has(asker.id) ? view : null
  }

  return {
    access,
    ask: async () => {
      let found = await access()
      if (found.state === 'signed-out') {
        await app.signIn().catch(() => {})
        found = await access()
      }
      if (found.state === 'locked') {
        await app.state().session?.library.unlock().catch(() => {})
        found = await access()
      }
      const { session } = app.state()
      if (found.state !== 'ask' || !await options.question(asker.name)) return found
      const files = await open()
      if (typeof files === 'string') return { state: files }
      // Someone else may be signed in by now, and was not asked. The yes counts here before it is stored, which can take for
      // ever in a full account, and the frame lies over the app's page until this answers.
      if (files === session) await Promise.race([createApps(files.library, { now }).allow(asker.id), new Promise(resolve => setTimeout(resolve, STORE_MS))])
      return access()
    },
    save: async (file: FileToSave, { onProgress, signal }: SaveOptions = {}) => {
      if (!isFileToSave(file)) throw new Error('drive: save takes a path, a size, a date and a read function')
      const report = (loaded: number) => void Promise.resolve(onProgress?.(loaded)).catch(() => {})
      try {
        return await inTurn(async () => {
          const files = await open()
          if (typeof files === 'string') return { refused: 'unavailable' }
          return await saveFile(files, asker, file, { now, signal, onProgress: report, sleep: options.sleep }) ?? { refused: 'not-allowed' }
        }, signal)
      } catch (error) {
        return { refused: signal?.aborted ? 'stopped' : REFUSALS[errorCode(error) ?? ''] ?? 'unavailable' }
      }
    },
    saved: async ids => {
      const view = await seen()
      return view && Object.fromEntries(ids.map(id => [id, fateOf(view, id)]))
    },
    link: async id => {
      const view = await seen()
      return view && addressOf(view, id)
    },
  }
}
