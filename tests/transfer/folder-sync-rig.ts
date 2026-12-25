// Computers that keep a folder like Drive with the real engine, on disks and an account in memory, and a person at Drive's own
// page. The clock moves only in `pass`, from one timer to the next.
import type { Changes, Row } from '../../src/domain/folder-agreed'
import type { Id } from '../../src/domain/types'
import type { Library } from '../../src/library/library'
import type { FolderState, FolderSync } from '../../src/transfer/folder-sync'
import type { Held } from '../../src/transfer/folder-drafts'
import type { Longest } from '../fake/disk'

import { createHash } from 'node:crypto'
import { afterEach } from 'vite-plus/test'

import { sealedSize } from '../../src/backends/fkn'
import { newKey } from '../../src/crypto/dkc1'
import { agree } from '../../src/domain/folder-agreed'
import { isLeftAlone, placesIn } from '../../src/domain/folder-names'
import { isFile } from '../../src/domain/types'
import { createFolderDisk } from '../../src/transfer/folder-disk'
import { createFolderSync } from '../../src/transfer/folder-sync'
import { purgeTrash, sweepTrash } from '../../src/transfer/purge'
import { createPage } from '../domain/folder-rig'
import { open as openFolder } from '../fake/directory'
import { createDisk } from '../fake/disk'
import { ACCOUNT } from '../library/helpers'
import { fakeMedia } from '../media/fake'
import { storageWorld } from './storage-rig'

const running: FolderSync[] = []

afterEach(() => {
  for (const sync of running.splice(0)) void sync.close()
})

export const createFolderWorld = ({ next = () => 0.5 }: { next?: () => number } = {}) => {
  const shared = storageWorld()
  const { server } = shared
  const timers = new Set<{ at: number, run: () => void }>()
  /** Those that run, each with a promise for when nobody waits for it any more. */
  const syncs = new Map<FolderSync, Promise<void>>()
  /** The bytes of every content that was ever stored, also of those that are gone. */
  const stored = new Map<Id, string>()
  const texts = new Map<string, string>()
  let last = 0
  /** Later each time, as a disk tells two writes apart. */
  const tick = () => (last = Math.max(last + 1, server.time()))

  const hashOf = (text: string) => {
    const hash = createHash('sha256').update(text).digest('hex')
    texts.set(hash, text)
    return hash
  }
  const remember = (library: Library) => {
    const look = () => {
      for (const { id, sha256 } of library.view().contents.values()) if (sha256 && !stored.has(id)) stored.set(id, texts.get(sha256) ?? 'unknown bytes')
    }
    library.subscribe(look)
    look()
  }
  const schedule = (run: () => void, ms: number) => {
    const timer = { at: server.time() + ms, run }
    timers.add(timer)
    return () => void timers.delete(timer)
  }

  /** Lets time go by, with all that happens meanwhile. It rejects where something never rests, which would take it for ever. */
  const pass = async (ms: number) => {
    const until = server.time() + ms
    for (let ran = 0; ; ran++) {
      if (ran > 1_000 + ms / 10_000) throw new Error('Something never rests.')
      for (const [sync, isLeft] of syncs) await Promise.race([sync.idle(), isLeft])
      const [timer] = [...timers].sort((a, b) => a.at - b.at)
      if (!timer || timer.at > until) break
      timers.delete(timer)
      await server.advance(Math.max(0, timer.at - server.time()))
      timer.run()
    }
    await server.advance(until - server.time())
  }

  const page = async () => {
    const device = await shared.device()
    const { library, parts } = device
    remember(library)
    const content = (text: string, id: Id = crypto.randomUUID()): Held => {
      const [data, key] = [new TextEncoder().encode(text), newKey()]
      const url = `https://cdn.fkn.app/${crypto.randomUUID()}`
      server.state.objects.set(url, { url, owner: ACCOUNT, key, data, size: data.length, status: 'ready', created: server.time(), seq: server.nextSeq() })
      return { contentId: id, drafts: [
        { e: 'content', id, g: 'blob', v: { size: data.length, mime: 'text/plain', key, sha256: hashOf(text) } },
        { e: 'content', id, g: 'replica', k: 'fkn', v: { locator: url, encrypted: true, storedSize: sealedSize(data.length) } },
      ] }
    }
    const web = createPage({ view: library.view, sync: () => library.sync(), commit: drafts => void library.commit(drafts).catch(() => {}), content }, { now: server.time, newId: () => crypto.randomUUID() })
    return { ...web, device, deleteForGood: (id: Id) => purgeTrash(parts, [id]) }
  }

  /**
   * `cutIn` runs before each look of the engine at the disk, and before each piece of a file it reads or writes. The clock of
   * the computer is `ahead` of the others.
   */
  const computer = async (name: string, options: { knowsCase?: boolean, isWindows?: boolean, longest?: Longest, files?: Record<string, string>, cutIn?: () => Promise<void> | void, ahead?: number } = {}) => {
    const open = async () => {
      const device = await shared.device({
        now: () => server.time() + (options.ahead ?? 0),
        files: files => ({ ...files, list: () => {
          asked.count++
          return files.list()
        } }),
      })
      remember(device.library)
      // As every start of Drive does.
      await sweepTrash(device.parts, server.time())
      return device
    }
    const asked = { count: 0 }
    const folder = createDisk({ now: tick, knowsCase: options.knowsCase, longest: options.longest, files: options.files })
    folder.write(`.fkn-drive/${name}`, '')
    /** What is agreed, as it is kept on the device. */
    const agreed = { rows: new Map<string, Row>(), dirs: new Map<string, Id>() }
    const states: FolderState[] = []
    const brought: string[] = []
    const media = fakeMedia({ hash: async file => hashOf(await file.text()) })
    const self = {
      name,
      device: await open(),
      folder,
      agreed,
      states,
      brought,
      media,
      /** Called with each new device, before the engine starts on it. */
      opened: () => {},
      /** What keeping a row on the device may run into. */
      save: () => Promise.resolve(),
      /** How often this computer asked what is new in Drive. */
      asked,
      permission: 'granted' as PermissionState,
      refuses: (_: string) => false,
      room: Infinity,
      quota: async () => self.device.platform.files.quota(),
      /** How the folder stands, and why each file is skipped where any is. */
      state: () => {
        const last = states.at(-1)
        if (!last) return
        const { skipped, ...state } = last
        return { ...state, ...(skipped.count > 0 && { skipped: Object.fromEntries(skipped.first.map(({ path, why }) => [path, why])) }) }
      },
      /** The files of the folder with their text, without what Drive keeps in it for itself. */
      files: () => Object.fromEntries([...folder.files].filter(([path]) => !path.split('/').some(isLeftAlone)).map(([path, { bytes }]) => [path, bytes] as const).sort(([a], [b]) => (a < b ? -1 : 1))),
      dirs: () => [...folder.dirs].filter(path => !isLeftAlone(path)).sort(),
      sync: null as FolderSync | null,
      /** Closes the tab in the middle of everything and opens Drive again: nothing that is still on its way is kept or done. */
      crash: async () => {
        self.close()
        self.device = await open()
        self.start()
      },
      close: () => {
        self.end()
        self.device.library.close()
      },
      end: () => {},
      /** Keeps back all that it stores until the answer is called. Time goes by without it meanwhile. */
      offline: (): (() => void) => () => {},
      /** Hears what the engine does. */
      trace: (_: string) => {},
      start: () => {
        self.opened()
        let isDead = false
        /** What a closed tab waits for never comes. */
        const alive = async () => {
          if (isDead) await new Promise(() => {})
        }
        let room: Awaited<ReturnType<typeof self.quota>> | null = null
        const refreshQuota = async () => void (room = await self.quota())
        void refreshQuota()
        const root = openFolder(folder, { now: tick, isWindows: options.isWindows, permission: () => self.permission, refuses: name => self.refuses(name), room: () => self.room, cutIn: async () => {
          await alive()
          await options.cutIn?.()
          await alive()
        } })
        const sync = createFolderSync({
          parts: self.device.parts,
          disk: createFolderDisk(root, name, tick),
          agreed: { rows: new Map(agreed.rows), dirs: new Map(agreed.dirs) },
          save: async (changes: Changes) => {
            await alive()
            await self.save()
            self.trace(`agrees on ${JSON.stringify([[...changes.rows], [...changes.dirs]])}`)
            agree(agreed, changes)
          },
          media,
          health: self.device.health,
          quota: () => room,
          refreshQuota,
          onState: state => {
            states.push(state)
            self.trace(`is ${JSON.stringify(state)}`)
          },
          onBrought: (_, file) => void brought.push(file.name),
          now: server.time,
          schedule,
          random: next,
          deviceZone: () => 0,
        })
        let leave = () => {}
        const wait = () => {
          const { promise, resolve } = Promise.withResolvers<void>()
          syncs.set(sync, promise)
          leave = resolve
        }
        wait()
        running.push(sync)
        self.sync = sync
        self.end = () => {
          isDead = true
          syncs.delete(sync)
          leave()
          void sync.close()
        }
        self.offline = () => {
          leave()
          const release = self.device.platform.hold('files.write')
          return () => {
            release()
            wait()
          }
        }
        return sync
      },
    }
    return self
  }

  /** The files of Drive with their text, as a folder would have them. */
  const inDrive = (library: Library) => {
    const { files } = placesIn(library.view(), new Map())
    return Object.fromEntries([...files].map(([id, path]) => {
      const node = library.view().nodes.get(id)
      return [path, node && isFile(node) ? stored.get(node.contentId) : undefined] as const
    }).sort(([a], [b]) => (a < b ? -1 : 1)))
  }

  return { ...shared, stored, page, computer, pass, inDrive, stop: async (sync: FolderSync) => {
    await sync.close()
    syncs.delete(sync)
  } }
}

export type FolderWorld = ReturnType<typeof createFolderWorld>
export type FolderComputer = Awaited<ReturnType<FolderWorld['computer']>>
