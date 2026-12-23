// The reconciler makes copies nobody asked for by name, so it must never copy what is gone, never lose a working copy,
// and never hammer a storage that refuses it.
import type { Backend } from '../../src/backends/port'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { purge } from '../../src/transfer/purge'
import { ACCOUNT, webLocks } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from './storage-rig'

const HOUR = 60 * 60_000

describe('copies to the targets', () => {
  test('a mirror switched on gets every live content and present reaches wanted', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await d.addFile('f2', 'b.txt', 'two', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true))
    expect(d.reconciler().view().backends.has(mirror)).toBe(false)
    await d.storage.setMirror(mirror, true)
    expect(d.reconciler().view().backends.get(mirror)).toEqual({ wanted: 2, present: 0, misplaced: 0, error: null })
    await d.pass()
    expect(d.reconciler().view().backends.get(mirror)).toEqual({ wanted: 2, present: 2, misplaced: 0, error: null })
    expect(pathsOf(w.storeOf(mirror))).toHaveLength(2)
    expect(replicaOn(d.library, 'c-f1', mirror)?.locator).toMatch(/^objects\//)
  })

  test('the FKN mirror copies from an added primary, and FKN alone then reads it', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    await d.addFile('f1', 'a.txt', 'kept on the box', [primary])
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    await d.storage.setFknMirror(true)
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toHaveLength(1)
    d.wraps.set(primary, backend => ({ ...backend, open: () => Promise.reject(platformError('unavailable', 'off')) }))
    expect(await d.read('a.txt')).toBe('kept on the box')
  })

  test('a copy that another device has made since the pass began is not made again', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const mirror = await d.storage.add(dav('Mirror', true, true))
    for (const id of ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']) await d.addFile(id, `${id}.txt`, id, [FKN_BACKEND])
    let others: Promise<void> | null = null
    let puts = 0
    d.wraps.set(mirror, backend => ({ ...backend, put: async (...args) => {
      puts++
      await (others ??= away.library.sync().then(() => away.pass()))
      return backend.put(...args)
    } }))
    await d.pass()
    expect(puts).toBe(4)
    expect(pathsOf(w.storeOf(mirror))).toHaveLength(6)
  })

  // A folder on this device is another one on each computer, and a person can change a file on a server by hand.
  test.for([
    ['in a folder that is another one here', { kind: 'local', name: 'Folder', encrypted: false, mirror: false }, 'milk, eggs and bread'],
    ['on a server where it was changed', dav('Nas', false), 'no thesis'],
  ] as const)('no copy is made of what lies at the place of a file %s', async ([, config, other]) => {
    const w = storageWorld()
    const d = await w.device()
    const source = await d.storage.add(config)
    await d.addFile('f1', 'notes.txt', 'my thesis', [source])
    await w.storeOf(source).store.put('notes.txt', new Blob([other]))
    const box = await d.storage.add(dav('Box', false, true))
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(d.reconciler().view().backends.get(box)).toMatchObject({ wanted: 1, present: 0, error: null })
    await w.storeOf(source).store.put('notes.txt', new Blob(['my thesis']))
    await w.server.advance(HOUR)
    await d.pass()
    expect(textAt(w.storeOf(box), 'notes.txt')).toBe('my thesis')
  })

  test('a trashed content gets no copy', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 5 }])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.pass()
    expect(replicaOn(d.library, 'c-f1', mirror)).toBeUndefined()
    expect(pathsOf(w.storeOf(mirror))).toEqual([])
    expect(d.reconciler().view().backends.get(mirror)).toEqual({ wanted: 0, present: 0, misplaced: 0, error: null })
  })

  test.for(['deleted', 'trashed', 'on a storage removed'] as const)('a content %s while its copy is made leaves no replica and the copy is removed', async which => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    let arrive = () => {}
    let release = () => {}
    const arrived = new Promise<void>(resolve => {
      arrive = resolve
    })
    const released = new Promise<void>(resolve => {
      release = resolve
    })
    d.wraps.set(mirror, backend => ({
      ...backend,
      put: async (data, options) => {
        const stored = await backend.put(data, options)
        arrive()
        await released
        return stored
      },
    }))
    d.reconciler().kick()
    const passing = d.fire(2_000)
    await arrived
    expect(pathsOf(w.storeOf(mirror))).toHaveLength(1)
    if (which === 'deleted') await purge(d.parts, ['f1'])
    else if (which === 'trashed') await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 5 }])
    else await d.storage.remove(mirror)
    release()
    await passing
    expect(replicaOn(d.library, 'c-f1', mirror)).toBeUndefined()
    expect(pathsOf(w.storeOf(mirror))).toEqual([])
  })
})

// They hear of the same new files at once, and are equally quick.
test('two devices that are open share the work', async () => {
  const FILES = 40
  const w = storageWorld()
  const devices = [await w.device(), await w.device()]
  const box = await devices[0]!.storage.add(dav('Box', false, true))
  for (let index = 0; index < FILES; index++) await devices[0]!.addFile(`f${index}`, `${index}.txt`, `${index}`, [FKN_BACKEND])
  let copies = 0
  for (const { library, wraps } of devices) {
    await library.sync()
    wraps.set(box, backend => ({ ...backend, put: async (...args) => {
      copies++
      await new Promise(resolve => setTimeout(resolve, 5))
      return backend.put(...args)
    } }))
  }
  await Promise.all(devices.map(({ pass }) => pass()))
  expect(copies).toBeLessThan(1.5 * FILES)
})

describe('kicks', () => {
  test('kicks that keep coming do not push the pass further away', async () => {
    const w = storageWorld()
    const d = await w.device()
    d.reconciler().kick()
    d.reconciler().kick()
    d.reconciler().kick()
    expect(d.timers.filter(timer => timer.live && timer.ms === 2_000)).toHaveLength(1)
    expect(d.timers.filter(timer => timer.ms === 2_000)).toHaveLength(1)
    await d.fire(2_000)
    d.reconciler().kick()
    expect(d.timers.filter(timer => timer.live && timer.ms === 2_000)).toHaveLength(1)
  })
})

describe('reads', () => {
  test('a lost FKN object falls over to the mirror, which goes first for the next 60 s', async () => {
    const w = storageWorld()
    const d = await w.device()
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.addFile('f1', 'a.txt', 'safe twice', [FKN_BACKEND, mirror])
    let fknOpens = 0
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      open: (...args: Parameters<Backend['open']>) => {
        fknOpens++
        return backend.open(...args)
      },
    }))
    w.server.state.objects.delete(replicaOn(d.library, 'c-f1', FKN_BACKEND)!.locator)
    expect(await d.read('a.txt')).toBe('safe twice')
    expect(fknOpens).toBe(1)
    await w.server.advance(59_999)
    expect(await d.read('a.txt')).toBe('safe twice')
    expect(fknOpens).toBe(1)
    await w.server.advance(1)
    expect(await d.read('a.txt')).toBe('safe twice')
    expect(fknOpens).toBe(2)
  })
})

describe('failures', () => {
  test('a failing backend backs off, reports its error, and recovers', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    let puts = 0
    d.wraps.set(mirror, backend => ({
      ...backend,
      put: (...args: Parameters<Backend['put']>) => {
        puts++
        return backend.put(...args)
      },
    }))
    w.storeOf(mirror).state.fail = 'unavailable'
    await d.pass()
    expect(puts).toBe(1)
    expect(d.reconciler().view().backends.get(mirror)).toEqual({ wanted: 1, present: 0, misplaced: 0, error: 'unavailable' })
    await d.pass()
    expect(puts).toBe(1)
    expect(d.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([60_000])
    w.storeOf(mirror).state.fail = null
    await w.server.advance(60_000)
    await d.fire(60_000)
    expect(puts).toBe(1)
    expect(d.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([240_000])
    await w.server.advance(240_000)
    await d.fire(240_000)
    expect(puts).toBe(2)
    expect(d.reconciler().view().backends.get(mirror)).toEqual({ wanted: 1, present: 1, misplaced: 0, error: null })
  })

  // As a proxy that gives up before the server behind it is done. The person opens Drive anew now and then.
  test.for([['copied', false], ['renamed', true]] as const)('a file that is %s is not stored again and again by a storage that takes it and answers an error', async ([, renamed]) => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'film.mp4', 'a long film', [renamed ? box : FKN_BACKEND])
    if (renamed) await d.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'holiday.mp4' }])
    let tries = 0
    const late = async <T>(work: Promise<T>): Promise<T> => {
      const answer = await work
      if (++tries <= 4) throw platformError('unavailable', 'PUT answered 504')
      return answer
    }
    d.wraps.set(box, backend => ({ ...backend, put: (...args) => late(backend.put(...args)), move: (...args) => late(backend.move!(...args)) }))
    for (let round = 0; round < 6; round++) {
      d.reconciler().kick()
      await d.fire(2_000)
      await w.server.advance(HOUR + 1)
      if (round % 2 === 0) d.restart()
    }
    expect(tries).toBe(5)
    const name = replicaOn(d.library, 'c-f1', box)?.locator
    expect(pathsOf(w.storeOf(box))).toEqual([name, renamed ? 'holiday.mp4' : 'film.mp4'])
  })

  test('a second failure of the same copy waits twice as long', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    d.wraps.set(mirror, backend => ({ ...backend, put: () => Promise.reject(platformError('invalid', 'no')) }))
    await d.pass()
    expect(d.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([300_000])
    await w.server.advance(300_000)
    await d.fire(300_000)
    expect(d.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([600_000])
    expect(d.reconciler().view().backends.get(mirror)?.error).toBe(null)
  })

  test('nothing happens while another context holds the lock', async () => {
    const w = storageWorld()
    const names: string[] = []
    const d = await w.device({
      locks: {
        ...webLocks(),
        tryRun: async name => {
          names.push(name)
          return null
        },
      },
    })
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.pass()
    expect(names).toEqual([`drive:reconcile:${d.library.libraryId()}`])
    expect(pathsOf(w.storeOf(mirror))).toEqual([])
  })

  test('activeView exposes in-flight non-pack replications via subscribeActive without firing view subscribe per task', async () => {
    const w = storageWorld()
    const d = await w.device()
    await d.addFile('f1', 'active.txt', 'hello', [FKN_BACKEND])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    let arrive = () => {}
    let release = () => {}
    const arrived = new Promise<void>(resolve => {
      arrive = resolve
    })
    const released = new Promise<void>(resolve => {
      release = resolve
    })
    d.wraps.set(mirror, backend => ({
      ...backend,
      put: async (data, options) => {
        arrive()
        await released
        return backend.put(data, options)
      },
    }))
    const reconciler = d.reconciler()
    const viewSnapshots: Array<ReturnType<typeof reconciler.view>> = []
    const activeSnapshots: Array<ReadonlyMap<string, string>> = []
    const unsubView = reconciler.subscribe(() => viewSnapshots.push(reconciler.view()))
    const unsubActive = reconciler.subscribeActive(() => activeSnapshots.push(reconciler.activeView()))

    const initialActive = reconciler.activeView()
    expect(reconciler.activeView()).toBe(initialActive)
    expect(initialActive.size).toBe(0)

    reconciler.kick()
    const passing = d.fire(2_000)
    await arrived
    expect(reconciler.activeView().get('c-f1')).toBe(mirror)
    expect(activeSnapshots).toHaveLength(1)
    expect(viewSnapshots).toHaveLength(1)

    release()
    await passing
    expect(reconciler.activeView().size).toBe(0)
    expect(activeSnapshots).toHaveLength(2)
    expect(viewSnapshots).toHaveLength(2)
    unsubView()
    unsubActive()
  })
})
