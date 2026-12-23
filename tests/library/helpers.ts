import type { Draft } from '../../src/domain/ops'
import type { Id, LibraryView } from '../../src/domain/types'
import type { Channel, Library, LibraryOptions, Locks } from '../../src/library/library'
import type { Platform } from '../../src/platform/port'
import type { FakeServerOptions } from '../fake/server'

import { afterEach } from 'vite-plus/test'

import { LOG_PREFIX, SNAP_PREFIX } from '../../src/domain/ops'
import { createLibrary } from '../../src/library/library'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'

export const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
export const ACCOUNT = 'alice'

type Files = Platform['files']

const opened: Library[] = []

afterEach(() => {
  for (const library of opened.splice(0)) library.close()
})

/** One fake server, and devices and libraries on it that all read its clock. */
export const world = (options: FakeServerOptions = {}) => {
  const server = createFakeServer(options)
  const device = (account: string | null = ACCOUNT, locked = false) => createFakePlatform(server, { account, locked })
  const open = (files: Files, options: Partial<LibraryOptions> = {}) => {
    const library = createLibrary({ files, now: server.time, flushDelay: 0, ...options })
    opened.push(library)
    return library
  }
  return {
    server,
    device,
    open,
    /** A brand new device, synced once, that deletes nothing. */
    look: async () => {
      const library = open({ ...device().files, remove: () => Promise.reject(new Error('This device deletes nothing.')) })
      await library.sync()
      return library
    },
    paths: () => server.filePaths(ACCOUNT),
    bytes: (path: string) => server.account(ACCOUNT).files.get(path)?.data,
  }
}

export const logs = (paths: string[]) => paths.filter(path => path.startsWith(LOG_PREFIX))
export const snaps = (paths: string[]) => paths.filter(path => path.startsWith(SNAP_PREFIX))

export const commitFolders = async (library: Library, prefix: string, count: number) => {
  for (let index = 0; index < count; index++) await library.commit(folder(`${prefix}${index}`))
}

export const folder = (id: Id, name = id, parent: Id | null = null): Draft[] => [
  { e: 'folder', id, g: 'born', v: 1 },
  { e: 'folder', id, g: 'name', v: name },
  { e: 'folder', id, g: 'parent', v: parent },
]

export const file = (id: Id, name = id, parent: Id | null = null): Draft[] => [
  { e: 'content', id: `c-${id}`, g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } },
  { e: 'file', id, g: 'born', v: 1 },
  { e: 'file', id, g: 'name', v: name },
  { e: 'file', id, g: 'parent', v: parent },
  { e: 'file', id, g: 'body', v: { contentId: `c-${id}`, modifiedAt: 2 } },
]

const byKey = <T>(map: ReadonlyMap<string, T>) => [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1))

/** A view as plain sorted data, without its `rev`. */
export const plain = (view: LibraryView) => ({ nodes: byKey(view.nodes), contents: byKey(view.contents) })

/** Files whose `member` calls on matching paths wait at the gate until `release`. */
export const gate = (files: Files, member: 'read' | 'write' | 'remove', match: (path: string) => boolean) => {
  let arrive = () => {}
  let open = () => {}
  const arrived = new Promise<void>(resolve => {
    arrive = resolve
  })
  const released = new Promise<void>(resolve => {
    open = resolve
  })
  const writes: string[] = []
  const wait = async (path: string) => {
    if (!match(path)) return
    arrive()
    await released
  }
  return {
    files: {
      ...files,
      read: async (path: string) => {
        if (member === 'read') await wait(path)
        return files.read(path)
      },
      write: async (path: string, data: Uint8Array) => {
        writes.push(path)
        if (member === 'write') await wait(path)
        return files.write(path, data)
      },
      remove: async (path: string) => {
        if (member === 'remove') await wait(path)
        return files.remove(path)
      },
    } satisfies Files,
    arrived,
    release: open,
    writes,
  }
}

/** An in-memory stand-in for BroadcastChannel: a post reaches every other instance of the same name. */
export const hub = () => {
  const rooms = new Map<string, Set<(ops: Parameters<Channel['post']>[0]) => void>>()
  return (libraryId: string): Channel => {
    const own = new Set<(ops: Parameters<Channel['post']>[0]) => void>()
    const room = rooms.get(libraryId) ?? new Set()
    rooms.set(libraryId, room)
    return {
      post: ops => {
        for (const receive of room) if (!own.has(receive)) receive(ops)
      },
      listen: receive => {
        own.add(receive)
        room.add(receive)
        return () => {
          own.delete(receive)
          room.delete(receive)
        }
      },
    }
  }
}

/** Web Locks, shared by every tab they are given to. */
export const webLocks = (): Locks => {
  const held = new Map<string, Promise<void>>()
  const run: Locks['run'] = async (name, work) => {
    while (held.has(name)) await held.get(name)
    let end = () => {}
    held.set(name, new Promise(resolve => {
      end = resolve
    }))
    try {
      return await work()
    } finally {
      held.delete(name)
      end()
    }
  }
  return { run, tryRun: async (name, work) => (held.has(name) ? null : run(name, work)) }
}

/** Resolves once `check` holds, looking again on every notification. */
export const until = (library: Library, check: () => boolean) =>
  new Promise<void>(resolve => {
    if (check()) return resolve()
    const stop = library.subscribe(() => {
      if (!check()) return
      stop()
      resolve()
    })
  })

export const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
