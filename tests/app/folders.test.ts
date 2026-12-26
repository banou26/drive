// Which folders on this device are kept like Drive, and that one tab at a time does it, whichever is open.
import type { FolderMessage, FolderState } from '../../src/app/folders'
import type { Row } from '../../src/domain/folder-agreed'
import type { Id } from '../../src/domain/types'
import type { Locks } from '../../src/library/library'
import type { FolderStore, KeptFolder } from '../../src/transfer/folder-store'

import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'

import { createFolders } from '../../src/app/folders'
import { createSession } from '../../src/app/session'
import { createStorage } from '../../src/app/storage'
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { agree } from '../../src/domain/folder-agreed'
import { childrenOf } from '../../src/domain/tree'
import { FKN_BACKEND } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { open } from '../fake/directory'
import { createDisk } from '../fake/disk'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { fakeMedia } from '../media/fake'
import { turns } from '../transfer/random'
import { storageWorld } from '../transfer/storage-rig'

const MINUTE = 60_000

const closers: Array<() => void> = []

/** The library zips on other threads, which a busy machine lets wait while the time here goes on. This one does it at once. */
const zipping = (zip: (bytes: Uint8Array) => Uint8Array) => class extends TransformStream<Uint8Array, Uint8Array> {
  constructor() {
    const parts: Uint8Array[] = []
    super({
      transform: part => void parts.push(part),
      flush: controller => controller.enqueue(zip(Buffer.concat(parts))),
    })
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000, shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('CompressionStream', zipping(gzipSync))
  vi.stubGlobal('DecompressionStream', zipping(gunzipSync))
})

/** Lets time go by, and what is encrypted or stored meanwhile come to its end. */
const pass = async (ms: number) => {
  for (let at = 0; at < ms; at += 250) {
    await vi.advanceTimersByTimeAsync(250)
    await turns(4)
  }
}

afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** What one browser keeps for a library, which all its tabs share. */
const memoryStore = (): FolderStore & { rows: (id: Id) => string[] } => {
  const folders = new Map<Id, KeptFolder>()
  const agreed = new Map<Id, { rows: Map<string, Row>, dirs: Map<string, Id> }>()
  const of = (id: Id) => agreed.get(id) ?? { rows: new Map<string, Row>(), dirs: new Map<string, Id>() }
  return {
    all: async () => [...folders.values()],
    put: async folder => void folders.set(folder.id, folder),
    remove: async id => {
      folders.delete(id)
      agreed.delete(id)
    },
    agreed: async id => ({ rows: new Map(of(id).rows), dirs: new Map(of(id).dirs) }),
    save: async (id, changes) => {
      if (!folders.has(id)) return
      const all = of(id)
      agree(all, changes)
      agreed.set(id, all)
    },
    rows: id => [...of(id).rows.keys()],
  }
}

const memoryLocks = () => {
  const held = new Set<string>()
  const locks: Locks = { tryRun: async (name, run) => {
    if (held.has(name)) return null
    held.add(name)
    return run().finally(() => held.delete(name))
  } }
  return { held, locks }
}

/** One browser with tabs on a library, and somebody else who has Drive open elsewhere. */
const setup = async () => {
  const world = storageWorld()
  const store = memoryStore()
  const { held, locks } = memoryLocks()
  const handles = createMemoryLocalHandles()
  const tabs = new Set<(message: FolderMessage) => void>()
  const tab = async (inBackground = false) => {
    const device = await world.device()
    let own: ((message: FolderMessage) => void) | null = null
    const folders = createFolders(device.parts, {
      inBackground,
      store: async () => store,
      handles,
      media: fakeMedia(),
      locks,
      channel: {
        post: message => {
          for (const receive of tabs) if (receive !== own) receive(message)
        },
        listen: receive => {
          own = receive
          tabs.add(receive)
          return () => void tabs.delete(receive)
        },
      },
      now: Date.now,
    })
    closers.push(folders.close)
    return { ...device, folders, close: () => {
      folders.close()
      device.library.close()
    } }
  }
  const elsewhere = await world.device()
  const inDrive = async () => {
    await elsewhere.library.sync()
    return [...elsewhere.library.view().nodes.values()].filter(node => node.trashedAt === null).map(node => node.name).sort()
  }
  return { world, store, held, handles, tab, tabs, elsewhere, inDrive }
}

const disk = (files: Record<string, string>) => {
  let time = Date.now()
  const on = createDisk({ files, now: () => ++time })
  const texts = () => Object.fromEntries([...on.files].filter(([path]) => !path.startsWith('.')).map(([path, { bytes }]) => [path, bytes]))
  return { on, handle: open(on, { now: () => ++time }), texts, hidden: () => [...on.files.keys()].filter(path => path.startsWith('.')) }
}

const states = ({ folders }: { folders: ReturnType<typeof createFolders> }) => folders.view().map(({ name, status, left }) => [name, status, left])

test('a folder is kept like Drive from when it is added, by one tab, and every tab shows how it stands', async () => {
  const { held, tab, elsewhere, inDrive } = await setup()
  const [one, two] = [await tab(), await tab()]
  await elsewhere.addFile('f1', 'of-drive.txt', 'of Drive', ['fkn'])
  const mac = disk({ 'trip/a.txt': 'one' })
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  expect(mac.texts()).toEqual({ 'of-drive.txt': 'of Drive', 'trip/a.txt': 'one' })
  expect(await inDrive()).toEqual(['a.txt', 'of-drive.txt', 'trip'])
  expect(states(one)).toEqual([['My files', 'same', 0]])
  expect(states(two)).toEqual([['My files', 'same', 0]])
  expect(held.size).toBe(1)
  const late = await tab()
  await pass(250)
  expect(states(late)).toEqual([['My files', 'same', 0]])
})

test('a tab that is still open with an older Drive, and tells nothing of what is skipped, is understood', async () => {
  const { tab, tabs } = await setup()
  const { folders } = await tab()
  await folders.add(disk({}).handle, 'My files')
  await pass(MINUTE)
  const id = folders.view()[0]?.id ?? ''
  for (const receive of tabs) receive({ id, state: { status: 'working', left: 3 } as FolderState })
  expect(folders.view()).toEqual([{ id, name: 'My files', status: 'working', left: 3, skipped: { count: 0, first: [] } }])
})

test('another tab goes on once the one that did it is closed', async () => {
  const { tab, inDrive } = await setup()
  const [one, two] = [await tab(), await tab()]
  const mac = disk({ 'a.txt': 'one' })
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  one.close()
  mac.on.write('b.txt', 'two')
  mac.on.remove('a.txt')
  await pass(MINUTE)
  expect(await inDrive()).toEqual(['b.txt'])
  expect(states(two)).toEqual([['My files', 'same', 0]])
})

test('the background page lets go of a folder when the default storage needs a service page', async () => {
  const { held, tab } = await setup()
  const hidden = await tab(true)
  await hidden.folders.add(disk({}).handle, 'Local')
  await pass(5_000)
  expect(held.size).toBe(1)
  const site = await hidden.storage.add({ kind: 'site', name: 'Service', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false })
  await hidden.storage.setPrimary(site)
  await pass(10_000)
  expect(held.size).toBe(0)
  const visible = await tab()
  await pass(5_000)
  expect(held.size).toBe(1)
  visible.close()
  await pass(10_000)
  expect(held.size).toBe(0)
  await hidden.storage.setPrimary(FKN_BACKEND)
  await pass(5_000)
  expect(held.size).toBe(1)
})

test('what broke off when a tab was closed is gone from the folder once another one goes on', async () => {
  const { store, tab } = await setup()
  const one = await tab()
  const mac = disk({ 'a.txt': 'one' })
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  one.close()
  const [folder] = await store.all()
  mac.on.write(`.fkn-drive/${folder!.id}.1.tmp`, 'half of a film')
  await tab()
  await pass(MINUTE)
  expect(mac.hidden()).toEqual([`.fkn-drive/${folder!.id}`])
  expect(mac.texts()).toEqual({ 'a.txt': 'one' })
})

test('news from other devices come without anybody looking at Drive', async () => {
  const { tab, elsewhere } = await setup()
  const one = await tab()
  const mac = disk({})
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  await elsewhere.addFile('f1', 'news.txt', 'news', ['fkn'])
  await pass(2 * MINUTE)
  expect(mac.texts()).toEqual({ 'news.txt': 'news' })
})

test('a folder that is removed stays as it is, and so does Drive', async () => {
  const { store, held, tab, inDrive } = await setup()
  const [one, two] = [await tab(), await tab()]
  const mac = disk({ 'a.txt': 'one' })
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  const [folder] = one.folders.view()
  await two.folders.remove(folder!.id)
  mac.on.write('b.txt', 'two')
  await pass(2 * MINUTE)
  expect(mac.texts()).toEqual({ 'a.txt': 'one', 'b.txt': 'two' })
  expect(mac.hidden()).toEqual([])
  expect(await inDrive()).toEqual(['a.txt'])
  expect([states(one), states(two), store.rows(folder!.id), held.size]).toEqual([[], [], [], 0])
})

test('a folder that Drive uses already is refused, with all that holds it or lies in it', async () => {
  const { handles, tab } = await setup()
  const one = await tab()
  const mac = disk({ 'home/files/trip/a.txt': 'one', 'home/other/b.txt': 'two', 'box/c.txt': 'three' })
  const at = async (path: string) => {
    let dir = mac.handle
    for (const name of path.split('/')) dir = await dir.getDirectoryHandle(name)
    return dir
  }
  await one.folders.add(await at('home/files'), 'Files')
  const box = await one.storage.add({ kind: 'local', name: 'Box', encrypted: true, mirror: false })
  await handles.set(box, await at('box'))
  for (const path of ['home/files', 'home', 'home/files/trip', 'box']) {
    const handle = await at(path)
    for (const ask of [() => one.folders.preview(handle), () => one.folders.add(handle, 'Again')]) {
      await expect(ask(), path).rejects.toThrow('Drive uses this folder already.')
    }
  }
  await expect(one.folders.use(one.folders.view()[0]!.id, await at('box'))).rejects.toThrow('Drive uses this folder already.')
  // The folder of a storage that is to be kept like Drive instead, before the storage is removed.
  expect(await one.folders.preview(await at('box'), box)).toMatchObject({ toDrive: { count: 1 } })
  await expect(one.folders.preview(await at('home/files'), box)).rejects.toThrow('Drive uses this folder already.')
  await one.folders.add(await at('home/other'), 'Other')
  expect(one.folders.view().map(({ name }) => name)).toEqual(['Files', 'Other'])
  expect(await one.folders.overlaps(await at('home/files/trip'))).toBe(true)
  expect(await one.folders.overlaps(await at('box'))).toBe(false)
})

test('a folder in which the browser moves no file is refused, and nothing of the try stays in any', async () => {
  const one = await (await setup()).tab()
  const files = { 'a.txt': 'one' }
  const [phone, mac] = [createDisk({ files }), createDisk({ files })]
  const fixed = open(phone, { isFixed: true })
  await expect(one.folders.preview(fixed)).rejects.toThrow('This folder cannot be synced both ways.')
  await expect(one.folders.add(fixed, 'Phone')).rejects.toThrow('This folder cannot be synced both ways.')
  await one.folders.preview(open(mac))
  for (const on of [phone, mac]) expect([[...on.files.keys()], [...on.dirs]]).toEqual([['a.txt'], []])
  expect(one.folders.view()).toEqual([])
})

test('a folder that is kept like Drive takes no copies as a storage: each would come back as a new file', async () => {
  const { handles, tab } = await setup()
  const one = await tab()
  const mac = disk({ 'a.txt': 'one' })
  await one.folders.add(mac.handle, 'My files')
  const storage = createStorage(one.parts, { relay: one.platform.relay, handles, isKept: one.folders.overlaps })
  const entry = { id: 'box', kind: 'local', name: 'Box', encrypted: false, mirror: true } as const
  expect(await storage.test(entry, mac.handle)).toMatchObject({ ok: false })
  await expect(storage.linkFolder('box', mac.handle)).rejects.toThrow('Drive uses this folder already.')
  expect(await handles.get('box')).toBeNull()
  expect(await storage.test(entry, disk({}).handle)).toEqual({ ok: true })
})

test('a folder that was emptied at once goes on as a new one when a person says so, and Drive loses nothing', async () => {
  const { tab, inDrive } = await setup()
  const one = await tab()
  const all = { 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three', 'd.txt': 'four' }
  const mac = disk(all)
  await one.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  for (const path of Object.keys(all)) mac.on.remove(path)
  await pass(MINUTE)
  expect(states(one)).toEqual([['My files', 'other', 0]])
  await one.folders.use(one.folders.view()[0]!.id)
  await pass(MINUTE)
  expect(mac.hidden()).toEqual([`.fkn-drive/${one.folders.view()[0]!.id}`])
  expect(mac.texts()).toEqual(all)
  expect(await inDrive()).toEqual(Object.keys(all))
  expect(states(one)).toEqual([['My files', 'same', 0]])
})

test('a double click adds a folder once, and goes on with one that is not the one from before once', async () => {
  const { tab } = await setup()
  const one = await tab()
  const mac = disk({ 'a.txt': 'one' })
  const twice = (act: () => Promise<void>) => Promise.allSettled([act(), act()]).then(results => results.map(({ status }) => status))
  expect(await twice(() => one.folders.add(mac.handle, 'My files'))).toEqual(['fulfilled', 'rejected'])
  await pass(MINUTE)
  mac.on.remove('.fkn-drive')
  await pass(MINUTE)
  expect(states(one)).toEqual([['My files', 'other', 0]])
  const { id } = one.folders.view()[0]!
  expect(await twice(() => one.folders.use(id))).toEqual(['fulfilled', 'rejected'])
  await pass(MINUTE)
  expect(states(one)).toEqual([['My files', 'same', 0]])
})

test('a folder that moved is found again with all that was agreed, and any other one is taken as new', async () => {
  const { tab, inDrive } = await setup()
  const one = await tab()
  const old = disk({ 'a.txt': 'one', 'b.txt': 'two' })
  await one.folders.add(old.handle, 'My files')
  await pass(MINUTE)
  // The same files at another place, where one was deleted meanwhile.
  const moved = disk({})
  for (const [path, file] of old.on.files) moved.on.place(path, file)
  moved.on.remove('b.txt')
  old.on.closed.add('')
  await one.folders.use(one.folders.view()[0]!.id, moved.handle)
  await pass(MINUTE)
  expect(await inDrive()).toEqual(['a.txt'])

  const other = disk({ 'c.txt': 'three' })
  await one.folders.use(one.folders.view()[0]!.id, other.handle)
  await pass(MINUTE)
  expect(other.texts()).toEqual({ 'a.txt': 'one', 'c.txt': 'three' })
  expect(await inDrive()).toEqual(['a.txt', 'c.txt'])
  expect(one.folders.view().map(({ name }) => name)).toEqual(['My files'])
})

test('after a person allows a folder again it goes on at once, whichever tab does it', async () => {
  const { tab, inDrive } = await setup()
  const [one, two] = [await tab(), await tab()]
  let permission: PermissionState = 'granted'
  let time = Date.now()
  const on = createDisk({ files: { 'a.txt': 'one' }, now: () => ++time })
  await one.folders.add(open(on, { permission: () => permission, now: () => ++time }), 'My files')
  // As after a restart of the browser.
  permission = 'prompt'
  await pass(MINUTE)
  expect(states(two)).toEqual([['My files', 'denied', 0]])
  expect(await two.folders.allow(two.folders.view()[0]!.id)).toBe(false)
  permission = 'granted'
  expect(await two.folders.allow(two.folders.view()[0]!.id)).toBe(true)
  await pass(4_000)
  expect(await inDrive()).toEqual(['a.txt'])
})

const startSession = async (media = fakeMedia()) => {
  const [server, store] = [createFakeServer(), memoryStore()]
  const platform = createFakePlatform(server, { account: 'alice' })
  const session = createSession({
    platform,
    account: { id: 'alice', name: 'alice', image: null, premium: false, premiumUntil: null },
    now: server.time,
    origin: 'https://drive.example',
    tabId: 'tab',
    presence: { hold: () => {}, alive: async () => false },
    jobs: createMemoryJobStore,
    media,
    folders: () => store,
  })
  closers.push(session.close)
  await session.library.sync()
  return { platform, session }
}

test('a session makes small pictures of what a folder brings, takes the folder for no storage, and ends it with itself', async () => {
  const media = fakeMedia({ describe: async () => ({ kind: 'image', width: 4, height: 3, takenAt: 1 }) })
  const { session } = await startSession(media)
  const mac = disk({ 'a.jpg': 'a picture' })
  await session.folders.add(mac.handle, 'My files')
  await pass(MINUTE)
  expect([...session.library.view().contents.values()].filter(content => content.thumbs)).toHaveLength(1)
  await expect(session.storage.linkFolder('box', mac.handle)).rejects.toThrow('Drive uses this folder already.')
  session.close()
  mac.on.write('b.txt', 'two')
  await pass(MINUTE)
  expect(media.calls.hash).toBe(1)
})

test('FKN Desktop hears whether a folder is at work, and nothing for a person without one', async () => {
  const { platform, session } = await startSession()
  const mac = disk({ 'a.txt': 'one' })
  await pass(MINUTE)
  expect(platform.idleSaid()).toEqual([])
  await session.folders.add(mac.handle, 'My files')
  expect(platform.idleSaid()).toEqual([false])
  await pass(MINUTE)
  expect(platform.idleSaid()).toEqual([false, true])
  mac.on.write('b.txt', 'two')
  await pass(MINUTE)
  expect(platform.idleSaid()).toEqual([false, true, false, true])
  await session.folders.remove(session.folders.view()[0]!.id)
  expect(platform.idleSaid().at(-1)).toBe(undefined)
  await session.folders.add(mac.handle, 'My files')
  session.close()
  expect(platform.idleSaid().slice(-2)).toEqual([false, undefined])
})

test('with a folder at rest FKN Desktop still waits for an upload, a change that is not stored yet and a link', async () => {
  const { platform, session } = await startSession()
  await session.folders.add(disk({ 'trip/a.txt': 'one' }).handle, 'My files')
  await pass(MINUTE)
  const trip = childrenOf(session.library.view(), null)[0]!.id
  for (const [member, work] of [
    ['objects.put', () => session.uploads.add([{ file: new File(['x'], 'x.txt'), path: [] }], null)],
    ['files.write', () => session.actions.star([trip], true)],
    ['objects.put', () => session.shares.create('folder', trip)],
  ] as const) {
    const release = platform.hold(member)
    void work()
    await pass(MINUTE)
    expect([session.folders.view()[0]!.status, platform.idleSaid().at(-1)]).toEqual(['same', false])
    release()
    await pass(MINUTE)
    expect(platform.idleSaid().at(-1)).toBe(true)
  }
})

test('before a folder is added a person sees what both would get', async () => {
  const { tab, elsewhere } = await setup()
  await elsewhere.addFile('f1', 'a.txt', 'one', ['fkn'])
  await elsewhere.addFile('f2', 'b.txt', 'of Drive', ['fkn'])
  await elsewhere.addFile('f3', 'c.txt', 'only there', ['fkn'])
  const one = await tab()
  const { handle, on } = disk({ 'a.txt': 'one', 'b.txt': 'here', 'trip/d.txt': 'only here', 'trip/e.txt': 'cannot be read' })
  on.unreadable.add('trip/e.txt')
  expect(await one.folders.preview(handle)).toEqual({ toDrive: { count: 2, size: 13 }, toFolder: { count: 2, size: 18 } })
  // As a Mac writes an accent, and in another case.
  await elsewhere.addFile('f4', 'Été.txt', 'summer', ['fkn'])
  const all = { 'A.txt': 'one', 'b.txt': 'of Drive', 'c.TXT': 'only there', ['Été.txt'.normalize('NFD')]: 'summer' }
  expect(await one.folders.preview(disk(all).handle)).toEqual({ toDrive: { count: 0, size: 0 }, toFolder: { count: 0, size: 0 } })
  // Without a connection nobody knows how much that is.
  one.platform.signOut()
  await expect(one.folders.preview(handle)).rejects.toThrow('Drive cannot be reached.')
})
