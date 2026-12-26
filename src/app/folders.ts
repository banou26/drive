import type { LocalHandles } from '../backends/local-handles'
import type { Health } from '../backends/open'
import type { Id } from '../domain/types'
import type { Locks } from '../library/library'
import type { MediaTools } from '../media/tools'
import type { Quota } from '../platform/port'
import type { FolderStore, KeptFolder } from '../transfer/folder-store'
import type { FolderState, FolderSync } from '../transfer/folder-sync'
import type { Parts } from '../transfer/purge'

import { placesIn } from '../domain/folder-names'
import { folded } from '../domain/name'
import { isFile } from '../domain/types'
import { createFolderDisk } from '../transfer/folder-disk'
import { createFolderSync } from '../transfer/folder-sync'
import { needsServicePage } from '../transfer/policy'
import { serial } from './serial'

export { canMoveFiles } from '../transfer/folder-disk'
export type { FolderState, FolderStatus, Skipped } from '../transfer/folder-sync'

/** A folder on this device that is kept like Drive. */
export type FolderView = FolderState & { id: Id, name: string }

export type Amount = { count: number, size: number }

/** The commands over the folders on this device that are kept like Drive, whichever tab does it. */
export type FolderCommands = {
  subscribe: (listener: () => void) => () => void
  /** The same array until something changes. */
  view: () => readonly FolderView[]
  /**
   * What Drive and a folder would get from each other. Files of one place and size count as the same. Refused for a folder
   * that is, holds or lies in another that Drive uses, but for the storage `leaving`, which it is to be kept instead of.
   */
  preview: (handle: FileSystemDirectoryHandle, leaving?: Id) => Promise<{ toDrive: Amount, toFolder: Amount }>
  /** Keeps a folder like Drive from now on. Refused like `preview`. */
  add: (handle: FileSystemDirectoryHandle, name: string) => Promise<void>
  /** Ends that. All files stay, here and in Drive. */
  remove: (id: Id) => Promise<void>
  /** Asks the person for access to the folder where that is needed, and goes on at once. Needs a user gesture. */
  allow: (id: Id) => Promise<boolean>
  /**
   * Goes on with the folder at `handle`, or without one with what is there now. Unless it is the folder from before at
   * another place, the two come together as if it were new, so nothing that it lacks is deleted in Drive.
   */
  use: (id: Id, handle?: FileSystemDirectoryHandle) => Promise<void>
  /** Whether a folder is, holds or lies in one that is kept like Drive. */
  overlaps: (handle: FileSystemDirectoryHandle) => Promise<boolean>
  close: () => void
}

/** Between the tabs of a library: how a folder stands, who does it, that one is to be looked at again, or that the list has changed. */
export type FolderMessage = { id: Id, state: FolderState } | { kick: Id } | 'who' | 'changed'

export type FolderChannel = { post: (message: FolderMessage) => void, listen: (receive: (message: FolderMessage) => void) => () => void }

type Permitted = { requestPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState> }

/** Another tab can be closed at any time, and then this one goes on with its folders. */
const AGAIN_MS = 5_000
/** Nobody else asks what is new in Drive while no tab is seen. */
const SYNC_MS = 60_000
const PATIENCE_MS = 3_000

const STARTING: FolderState = { status: 'working', left: 0, skipped: { count: 0, first: [] } }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const isInOneOf = async (handle: FileSystemDirectoryHandle, others: readonly FileSystemDirectoryHandle[]) => {
  for (const other of others) if (await other.resolve(handle) || await handle.resolve(other)) return true
  return false
}

export const createFolders = (parts: Parts, deps: {
  store: () => Promise<FolderStore>
  /** The folders of storages, which Drive writes into too. */
  handles: Pick<LocalHandles, 'get'>
  media: Pick<MediaTools, 'hash' | 'describe'>
  health?: Health
  quota?: () => Quota | null
  refreshQuota?: () => Promise<void>
  onBrought?: (contentId: Id, file: File) => void
  locks?: Locks
  inBackground?: boolean
  channel?: FolderChannel
  now?: () => number
  newId?: () => Id
}): FolderCommands => {
  const { library } = parts
  const { channel, locks } = deps
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const listeners = new Set<() => void>()
  const states = new Map<Id, FolderState>()
  const runners = new Map<Id, { sync: FolderSync | null, stop: () => Promise<void> }>()
  let list: readonly KeptFolder[] = []
  let current: readonly FolderView[] = []
  let isClosed = false

  const publish = () => {
    // A tab that is still open with an older Drive may not tell all of it.
    current = list.map(({ id, name }) => ({ id, name, ...STARTING, ...states.get(id) }))
    for (const listener of listeners) listener()
  }
  const find = (id: Id): KeptFolder => {
    const folder = list.find(each => each.id === id)
    if (!folder) throw new Error('That folder is gone.')
    return folder
  }

  const run = (folder: KeptFolder) => {
    const { id, handle } = folder
    const { promise: isOver, resolve: end } = Promise.withResolvers<void>()
    let isStopped = false
    const keep = async () => {
      const disk = createFolderDisk(handle, id)
      await disk.tidy().catch(() => {})
      const store = await deps.store()
      const agreed = await store.agreed(id)
      const sync = createFolderSync({
        ...deps,
        parts,
        disk,
        agreed,
        save: changes => store.save(id, changes),
        onState: state => {
          states.set(id, state)
          channel?.post({ id, state })
          publish()
        },
      })
      runner.sync = sync
      const poll = setInterval(() => void library.sync(), SYNC_MS)
      await isOver
      clearInterval(poll)
      await sync.close()
    }
    const alone = locks ?? { tryRun: (_, each) => each() } satisfies Locks
    const done = (async () => {
      while (!isStopped) {
        await alone.tryRun(`drive:folder:${library.libraryId()}:${id}`, keep).catch(() => null)
        await Promise.race([isOver, sleep(AGAIN_MS)])
      }
    })()
    const runner = { sync: null as FolderSync | null, stop: () => {
      isStopped = true
      end()
      return done
    } }
    runners.set(id, runner)
  }

  /** Lets go of every folder. What one still waits for may never come, such as a connection. */
  const stop = async () => {
    const stopping = [...runners.values()].map(runner => runner.stop())
    runners.clear()
    await Promise.race([Promise.all(stopping), sleep(PATIENCE_MS)])
  }

  const canRun = () => !deps.inBackground || !needsServicePage(library.view())
  let available = canRun()
  const load = async () => {
    const found = await (await deps.store()).all()
    if (isClosed) return
    list = found.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    if (available) for (const folder of list) if (!runners.has(folder.id)) run(folder)
    publish()
  }

  const inTurn = serial()
  const stopFollowing = deps.inBackground && library.subscribe(() => {
    if (canRun() === available) return
    available = canRun()
    void inTurn(() => available ? load() : stop()).catch(() => {})
  })
  /** All that `write` relies on it has to look at itself: another change can come before it, as after a double click. */
  const change = (write: (store: FolderStore) => Promise<void>) => inTurn(async () => {
    await stop()
    try {
      await write(await deps.store())
      channel?.post('changed')
    } finally {
      await load()
    }
  })

  const isKept = (handle: FileSystemDirectoryHandle, except?: Id) => isInOneOf(handle, list.filter(({ id }) => id !== except).map(folder => folder.handle))
  const isStorage = async (handle: FileSystemDirectoryHandle, except?: Id) => {
    const local = [...library.view().backends.values()].filter(({ id, kind }) => kind === 'local' && id !== except)
    return isInOneOf(handle, (await Promise.all(local.map(({ id }) => deps.handles.get(id)))).filter(each => each !== null))
  }
  const check = async (handle: FileSystemDirectoryHandle, except?: Id) => {
    if (await isKept(handle, except) || await isStorage(handle, except)) throw new Error('Drive uses this folder already.')
    if (!await createFolderDisk(handle, newId()).canMove()) throw new Error('This folder cannot be synced both ways.')
  }

  const put = async (store: FolderStore, handle: FileSystemDirectoryHandle, name: string) => {
    const id = newId()
    await createFolderDisk(handle, id).mark()
    await store.put({ id, name, handle })
  }

  const stopListening = channel?.listen(message => {
    if (message === 'changed') {
      void inTurn(() => stop().then(load)).catch(() => {})
    } else if (message === 'who') {
      for (const [id, { sync }] of runners) {
        const state = states.get(id)
        if (sync && state) channel.post({ id, state })
      }
    } else if ('kick' in message) {
      runners.get(message.kick)?.sync?.kick()
    } else {
      states.set(message.id, message.state)
      publish()
    }
  })
  void inTurn(load).then(() => channel?.post('who'), () => {})

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    view: () => current,
    preview: async (handle, leaving) => {
      await check(handle, leaving)
      await library.sync()
      if (library.status() !== 'ready') throw new Error('Drive cannot be reached.')
      const { files } = await createFolderDisk(handle).look()
      const view = library.view()
      const here = new Map([...files].flatMap(([path, seen]) => (seen ? [[folded(path), seen.size] as const] : [])))
      const inDrive = new Map([...placesIn(view, new Map()).files].map(([id, path]) => {
        const node = view.nodes.get(id)
        return [folded(path), node && isFile(node) ? view.contents.get(node.contentId)?.size ?? 0 : 0]
      }))
      const lacking = (these: ReadonlyMap<string, number>, others: ReadonlyMap<string, number>): Amount => {
        const sizes = [...these].flatMap(([path, size]) => (others.get(path) === size ? [] : [size]))
        return { count: sizes.length, size: sizes.reduce((sum, size) => sum + size, 0) }
      }
      return { toDrive: lacking(here, inDrive), toFolder: lacking(inDrive, here) }
    },
    add: (handle, name) => change(async store => {
      await check(handle)
      await put(store, handle, name)
    }),
    remove: async id => {
      const { handle } = find(id)
      await change(store => store.remove(id))
      await createFolderDisk(handle, id).tidy(true).catch(() => {})
    },
    allow: async id => {
      const { handle } = find(id)
      const isAllowed = await (handle as Permitted).requestPermission?.({ mode: 'readwrite' }) === 'granted'
      if (!isAllowed) return false
      runners.get(id)?.sync?.kick()
      channel?.post({ kick: id })
      return true
    },
    use: (id, picked) => change(async store => {
      const { name, handle } = find(id)
      if (picked) await check(picked, id)
      if (picked && await createFolderDisk(picked, id).isMarked()) return store.put({ id, name, handle: picked })
      await put(store, picked ?? handle, name)
      await store.remove(id)
      await createFolderDisk(handle, id).tidy(true).catch(() => {})
    }),
    overlaps: isKept,
    close: () => {
      isClosed = true
      if (stopFollowing) stopFollowing()
      stopListening?.()
      for (const { stop: end } of runners.values()) void end()
      listeners.clear()
    },
  }
}
