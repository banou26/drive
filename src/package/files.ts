import type { App } from '../app/follow'
import type { Backend } from '../backends/port'
import type { Id, LibraryView } from '../domain/types'
import type { Library, LibraryStatus } from '../library/library'
import type { AccountInfo } from '../platform/port'
import type { Access, DriveFiles, FileToSave, SaveOptions, SaveRefusal } from './contract'

import { createApps } from '../app/apps'
import { APPS, appKey } from '../domain/apps'
import { isTime } from '../domain/clock'
import { isTrashed, parentOf } from '../domain/tree'
import { isFile } from '../domain/types'
import { errorCode } from '../platform/port'
import { saveFile } from '../transfer/save'

export const DRIVE_FILES = 'drive-files@1'

/** A signed-in account's library, and FKN storage with the bytes that still fit on it: no other is within reach outside Drive's own page. */
export type Files = { account: AccountInfo, library: Library, fkn: Backend, room: () => Promise<number>, close: () => void }

const SITE = 'https://drive.fkn.app'
const PROGRESS_MS = 250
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

/** The app FKN's broker proved on a connection, `null` when it proved none or Drive does not know it. */
export const askerOf = (info: { brokered: boolean, package: string | null }): Asker | null => {
  const id = info.brokered === true ? appKey(info.package) : null
  const name = id === null ? undefined : APPS.get(id)
  return id !== null && name !== undefined ? { id, name } : null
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

const addressOf = (view: LibraryView, id: Id): string | null => {
  const node = view.nodes.get(id)
  if (!node) return null
  if (!isFile(node)) return `${SITE}/files/${id}`
  const folder = parentOf(view, id)
  return `${SITE}/files${folder === null ? '' : `/${folder}`}?item=${encodeURIComponent(id)}`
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

  const settled = () => new Promise<void>(resolve => {
    const check = () => {
      if (app.state().phase === 'loading') return
      stop()
      resolve()
    }
    const stop = app.subscribe(check)
    check()
  })

  /** The account's files once they are read, or what is in the way. */
  const open = async (): Promise<Files | State> => {
    await settled()
    const { session } = app.state()
    if (!session) return 'signed-out'
    await session.library.sync()
    return WAYS[session.library.status()] ?? session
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
      // Someone else may be signed in by now, and was not asked.
      if (files === session) await createApps(files.library, { now }).allow(asker.id)
      return access()
    },
    save: async (file: FileToSave, { onProgress, signal }: SaveOptions = {}) => {
      if (!isFileToSave(file)) throw new Error('drive: save takes a path, a size, a date and a read function')
      let told = 0
      const report = (loaded: number) => {
        if (!onProgress || now() - told < PROGRESS_MS) return
        told = now()
        void Promise.resolve(onProgress(loaded)).catch(() => {})
      }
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
      return view && Object.fromEntries(ids.map(id => [id, !view.nodes.has(id) ? 'gone' : isTrashed(view, id) ? 'trash' : 'there']))
    },
    link: async id => {
      const view = await seen()
      return view && addressOf(view, id)
    },
  }
}
