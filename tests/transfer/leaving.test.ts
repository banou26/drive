// Once a deleted file is gone from the library nothing else finds its copies on storage the person added, where anyone
// with access may read them, so deleting one for good is not over before every copy of it is.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { createActions } from '../../src/app/actions'
import { createProviders } from '../../src/app/providers'
import { createExternalBackend } from '../../src/backends/external'
import { untagged } from '../../src/backends/place'
import { FKN_BACKEND, PACK_MIME, TRASH_RETENTION_MS } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { leave } from '../../src/transfer/policy'
import { purge, purgeTrash, sweepTrash } from '../../src/transfer/purge'
import { createMemoryStore } from '../fake/raw'
import { ACCOUNT, gate, KEY } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from './storage-rig'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Something that has begun and goes on only once `release` is called. */
const hold = () => {
  let arrive = () => {}
  let release = () => {}
  const arrived = new Promise<void>(resolve => { arrive = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  return { arrive, arrived, held, release }
}

/** A file `kept` over a content already stored, as an upload of the same bytes makes. */
const linked = (contentId: string): Draft[] => [
  { e: 'file', id: 'kept', g: 'born', v: 1 },
  { e: 'file', id: 'kept', g: 'name', v: 'kept.txt' },
  { e: 'file', id: 'kept', g: 'parent', v: null },
  { e: 'file', id: 'kept', g: 'body', v: { contentId, modifiedAt: 1 } },
]

/** 250 contents deleted for good whose copies are still on `backendId`, more than one round of removals takes. */
const deleted = (backendId: string): Draft[] => Array.from({ length: 250 }, (_, index): Draft[] => [
  { e: 'content', id: `c${index}`, g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } },
  { e: 'content', id: `c${index}`, g: 'replica', k: backendId, v: { locator: `${index}.txt`, encrypted: false, storedSize: 3 } },
  leave(`c${index}`),
]).flat()

describe('the copies of a file deleted for good', () => {
  test.for([['readable', false], ['encrypted', true]] as const)('%s, one on storage that cannot be reached goes from whichever device reaches it first', async ([, encrypted]) => {
    const w = storageWorld()
    const d = await w.device()
    const [near, far] = [await d.storage.add(dav('Near', encrypted)), await d.storage.add(dav('Far', encrypted))]
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, near, far])
    w.storeOf(far).state.fail = 'unavailable'
    await purge(d.parts, ['f1'])
    expect(d.library.view().nodes.size).toBe(0)
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect([near, far].map(id => pathsOf(w.storeOf(id)).length)).toEqual([0, 1])

    w.storeOf(far).state.fail = null
    await (await w.device()).pass()
    expect(pathsOf(w.storeOf(far))).toEqual([])
    expect((await w.look()).view().contents.size).toBe(0)
  })

  test.for([['FKN', false], ['added storage', true]] as const)('one that another device made on %s before the deletion heard of it goes too', async ([, added]) => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'a.txt', 'one', [added ? FKN_BACKEND : box])
    await away.library.sync()
    await away.pass()
    expect([pathsOf(w.storeOf(box)).length, w.server.objectUrls(ACCOUNT).length]).toEqual([1, 1])
    await purge(d.parts, ['f1'])
    await d.pass()
    expect([pathsOf(w.storeOf(box)), w.server.objectUrls(ACCOUNT)]).toEqual([[], []])
    expect((await w.look()).view().contents.size).toBe(0)
  })

  test('one that another device is making while the file is deleted goes too', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await away.library.sync()
    const making = hold()
    away.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
      const stored = await backend.put(...args)
      making.arrive()
      await making.held
      return stored
    } }))
    const passing = away.pass()
    await making.arrived
    await purge(d.parts, ['f1'])
    await d.pass()
    making.release()
    await passing
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect((await w.look()).view().contents.size).toBe(0)
  })

  test('one on FKN that could not be removed goes a few minutes later, and only then is the room it took asked for', async () => {
    const w = storageWorld()
    let asked = 0
    const d = await w.device({ refreshQuota: () => { asked++ } })
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    let out = true
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      remove: replica => (out ? Promise.reject(platformError('unavailable', 'no')) : backend.remove(replica)),
    }))
    await purge(d.parts, ['f1'])
    await d.pass()
    expect([w.server.objectUrls(ACCOUNT).length, asked]).toEqual([1, 0])
    out = false
    await w.server.advance(5 * MINUTE)
    await d.fire(5 * MINUTE)
    expect([w.server.objectUrls(ACCOUNT).length, asked]).toEqual([0, 1])
    expect(d.library.view().contents.size).toBe(0)
  })

  test('the trash that is 30 days old leaves none either, and is swept once', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [box])
    await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 1 }])
    w.storeOf(box).state.fail = 'denied'
    await sweepTrash(d.parts, 1 + TRASH_RETENTION_MS)
    const { rev } = d.library.view()
    await sweepTrash(d.parts, 1 + TRASH_RETENTION_MS)
    expect([d.library.view().rev, d.library.view().nodes.size]).toEqual([rev, 0])
    w.storeOf(box).state.fail = null
    await (await w.device()).pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
  })

  test('a file stored at the path of one since is never taken for it, by a device that did not hear of it nor by one that did', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [box])
    w.storeOf(box).state.fail = 'unavailable'
    await purge(d.parts, ['f1'])
    await away.library.sync()
    w.storeOf(box).state.fail = null
    await d.pass()
    await d.addFile('f2', 'a.txt', 'two', [box])
    expect(away.library.view().contents.has('c-f1')).toBe(true)
    await away.pass()
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')

    w.storeOf(box).state.fail = 'unavailable'
    await purge(d.parts, ['f2'])
    w.storeOf(box).state.fail = null
    w.storeOf(box).objects.delete('a.txt')
    await d.addFile('f3', 'a.txt', 'new', [box])
    await d.pass()
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('new')
    expect([...d.library.view().contents.keys()]).toEqual(['c-f3'])
  })

  test.for([['before the pass', false], ['while others are removed', true]] as const)(
    'one that a file made on another device uses since stays, heard of %s', async ([, during]) => {
      const w = storageWorld()
      const [d, away] = [await w.device(), await w.device()]
      const box = await d.storage.add(dav('Box', false))
      for (let index = 0; index < 8; index++) await d.addFile(`f${index}`, `${index}.txt`, `${index}`, [box])
      await away.library.sync()
      if (!during) await away.library.commit(linked('c-f7'))
      let heard: Promise<void> | null = null
      d.wraps.set(box, backend => ({
        ...backend,
        remove: async replica => {
          if (during) await (heard ??= away.library.commit(linked('c-f7')).then(() => d.library.sync()))
          await backend.remove(replica)
        },
      }))
      await purge(d.parts, Array.from({ length: 8 }, (_, index) => `f${index}`))
      await d.pass()
      expect(await d.read('kept.txt')).toBe('7')
      expect(pathsOf(w.storeOf(box))).toEqual(['kept.txt'])
    })

  test('on FKN too, and it gets the copies back that were removed before', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const [box, far] = [await d.storage.add(dav('Box', false, true)), await d.storage.add(dav('Far', false, true))]
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box, far])
    await d.addFile('f2', 'b.txt', 'two', [FKN_BACKEND])
    await away.library.sync()
    await away.library.commit(linked('c-f2'))
    w.storeOf(far).state.fail = 'unavailable'
    await purge(d.parts, ['f1', 'f2'])
    await d.pass()
    expect([pathsOf(w.storeOf(box)), w.server.objectUrls(ACCOUNT).length]).toEqual([['kept.txt'], 1])
    await away.library.sync()
    expect(await away.read('kept.txt')).toBe('two')

    await away.library.commit(linked('c-f1'))
    w.storeOf(far).state.fail = null
    await w.server.advance(HOUR)
    await d.library.sync()
    await d.pass()
    expect([box, far].map(id => pathsOf(w.storeOf(id)).map(untagged))).toEqual([['kept.txt'], ['kept.txt']])
    expect(await d.read('kept.txt')).toBe('one')
  })

  test('a file that another device has restored is not deleted by one that still shows it in the trash', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    for (const id of ['f1', 'f2']) await d.addFile(id, `${id}.txt`, id, [FKN_BACKEND])
    await d.library.commit(['f1', 'f2'].map(id => ({ e: 'file', id, g: 'trash', v: 1 })))
    await away.library.sync()
    await createActions(away.library, { now: () => 2 }).restore(['f1'])
    await purgeTrash(d.parts, ['f1', 'f2'])
    await d.pass()
    expect([...d.library.view().nodes.keys()]).toEqual(['f1'])
    expect(await d.read('f1.txt')).toBe('f1')
  })

  test('a pack of small pictures that another device still shows stays', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false))
    const contentId = await d.addFile('f1', 'a.png', 'photo', [box])
    const { replica: { backendId, ...replica }, key } = await d.backends().get(box)!.put(new Blob(['pictures']), { place: { path: '.drive/thumbs/p1' } })
    await d.library.commit([
      { e: 'content', id: 'p1', g: 'blob', v: { size: 8, mime: PACK_MIME, key } },
      { e: 'content', id: 'p1', g: 'replica', k: backendId, v: replica },
      { e: 'content', id: contentId, g: 'thumbs', v: { grid: { pack: 'p1', offset: 0, length: 8 }, tint: '#102030' } },
    ])
    await away.library.sync()
    await away.library.commit(linked(contentId))
    await purge(d.parts, ['f1'])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toContain('.drive/thumbs/p1')
  })

  test('a content that no file uses, but that nobody deleted for good, keeps its copies', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [box])
    await d.library.commit([{ e: 'file', id: 'f1', g: 'dead', v: true }])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
  })

  // One that is out is not asked again and again, one that refuses some removes the others at once.
  test.for([['denied', 14, 6], ['unavailable', 5, 14]] as const)(
    'those a storage refuses to remove (%s) hold back neither the others nor what waits to be copied, and show no error', async ([code, requests, left]) => {
      const w = storageWorld()
      const d = await w.device()
      const box = await d.storage.add(dav('Box', false, true))
      const ids = Array.from({ length: 14 }, (_, index) => `f${index}`)
      for (const id of ids) await d.addFile(id, `${id}.txt`, id, [box])
      const stuck = ids.slice(0, 6).map(id => `${id}.txt`)
      const asked: string[] = []
      d.wraps.set(box, backend => ({
        ...backend,
        remove: replica => {
          asked.push(replica.locator)
          return stuck.includes(replica.locator) ? Promise.reject(platformError(code, 'no')) : backend.remove(replica)
        },
      }))
      await purge(d.parts, ids)
      await d.addFile('kept', 'kept.txt', 'kept', [FKN_BACKEND])
      await d.pass()
      expect(pathsOf(w.storeOf(box))).toContain('kept.txt')
      expect([asked.length, d.library.view().contents.size - 1]).toEqual([requests, left])
      for (let hour = 0; hour < 4; hour++) {
        await w.server.advance(HOUR)
        await d.pass()
      }
      expect(pathsOf(w.storeOf(box))).toEqual([...stuck, 'kept.txt'])
      expect(d.reconciler().view().backends.get(box)).toMatchObject({ wanted: 1, present: 1, error: null })
    })

  test('a storage that never answers a removal holds back no copy to another', async () => {
    const w = storageWorld()
    const d = await w.device()
    const [nas, mirror] = [await d.storage.add(dav('Nas', false)), await d.storage.add(dav('Mirror', false, true))]
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, nas])
    await purge(d.parts, ['f1'])
    await d.addFile('f2', 'b.txt', 'two', [FKN_BACKEND])
    const asking = hold()
    d.wraps.set(nas, backend => ({ ...backend, remove: () => asking.held }))
    d.wraps.set(mirror, backend => ({ ...backend, put: async (...args) => {
      asking.arrive()
      return backend.put(...args)
    } }))
    const passing = d.pass()
    await asking.arrived
    asking.release()
    await passing
    expect(pathsOf(w.storeOf(mirror))).toEqual(['b.txt'])
  })

  test('that a storage removes them does not hide that it takes no new copy', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('gone', 'gone.txt', 'gone', [FKN_BACKEND, box])
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    d.wraps.set(box, backend => ({ ...backend, put: () => Promise.reject(platformError('denied', 'full')) }))
    await d.pass()
    await w.server.advance(2 * MINUTE)
    await purge(d.parts, ['gone'])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(d.reconciler().view().backends.get(box)).toMatchObject({ error: 'denied' })
  })

  // Every device chooses a folder of its own for such a storage, and a disk can be unplugged.
  test('one that is not in the folder of this device waits for the device that has it, and holds back no other', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add({ kind: 'local', name: 'Folder', encrypted: false, mirror: false })
    await d.library.commit(deleted(box))
    await d.addFile('f1', 'a.txt', 'one', [box])
    await d.addFile('f2', 'b.txt', 'two', [box])
    await away.library.sync()
    const own = createMemoryStore()
    await own.store.put('b.txt', new Blob(['two']))
    away.wraps.set(box, () => createExternalBackend(away.library.view().backends.get(box)!, own.store))
    await purge(away.parts, ['f1', 'f2'])
    await away.pass()
    expect([pathsOf(own), pathsOf(w.storeOf(box))]).toEqual([[], ['a.txt', 'b.txt']])
    expect(away.reconciler().view().running).toBe(false)
    await d.library.sync()
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['b.txt'])
  })

  test.for([['deleted for good', false], ['switched off', true]] as const)('in a folder on this device, another file as large that took the name of a copy %s stays', async ([, switched]) => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add({ kind: 'local', name: 'Folder', encrypted: false, mirror: false })
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    if (switched) await createProviders(d.parts).set('f1', box, false)
    else await purge(d.parts, ['f1'])
    await w.storeOf(box).store.put('a.txt', new Blob(['two']))
    await d.pass()
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')
  })

  test('a storage that removes nothing is asked for 200 copies, and for no more until some time has passed', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    await d.library.commit(deleted(box))
    let asked = 0
    d.wraps.set(box, backend => ({
      ...backend,
      remove: () => {
        asked++
        return Promise.reject(platformError('denied', 'no'))
      },
    }))
    await d.pass()
    await d.pass()
    expect(asked).toBe(200)
    await w.server.advance(HOUR)
    await d.pass()
    expect(asked).toBe(400)
  })

  test('one of many that cannot be removed holds back none of the others', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    await d.library.commit(deleted(box))
    d.wraps.set(box, backend => ({
      ...backend,
      remove: async ({ locator }) => {
        if (locator === '0.txt') throw platformError('denied', 'no')
      },
    }))
    await d.pass()
    expect([...d.library.view().contents.keys()]).toEqual(['c0'])
  })

  test('of two files of the same bytes that two devices delete at once none is left', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'same', [box])
    await d.library.commit(linked('c-f1'))
    await away.library.sync()
    await purge(d.parts, ['f1'])
    await purge(away.parts, ['kept'])
    await d.library.sync()
    await sweepTrash(d.parts, w.server.time())
    await d.pass()
    expect([pathsOf(w.storeOf(box)), d.library.view().contents.size]).toEqual([[], 0])
  })

  test('Remove copies neither counts them nor forgets them', async () => {
    const w = storageWorld()
    const d = await w.device()
    const [box, far] = [await d.storage.add(dav('Box', false)), await d.storage.add(dav('Far', false))]
    await d.addFile('f1', 'a.txt', 'one', [box, far])
    for (const id of [box, far]) w.storeOf(id).state.fail = 'unavailable'
    await purge(d.parts, ['f1'])
    expect(await d.storage.evacuate(box)).toEqual({ removed: 0, kept: 0 })
    for (const id of [box, far]) w.storeOf(id).state.fail = null
    await d.pass()
    expect([box, far].map(id => pathsOf(w.storeOf(id)))).toEqual([[], []])
  })

  test('none goes before the deletion is stored', async () => {
    const w = storageWorld()
    let holding = false
    let writes!: ReturnType<typeof gate>
    const d = await w.device({ files: files => {
      writes = gate(files, 'write', path => holding && path.startsWith('v2/log/'))
      return writes.files
    } })
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [box])
    holding = true
    const purging = purge(d.parts, ['f1'])
    await writes.arrived
    const passing = d.pass()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
    writes.release()
    await Promise.all([purging, passing])
    expect(pathsOf(w.storeOf(box))).toEqual([])
  })

  test('the pack of its small pictures goes with it', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    const contentId = await d.addFile('f1', 'a.png', 'photo', [box])
    const { replica: { backendId, ...replica }, key } = await d.backends().get(box)!.put(new Blob(['pictures']), { place: { path: '.drive/thumbs/p1' } })
    await d.library.commit([
      { e: 'content', id: 'p1', g: 'blob', v: { size: 8, mime: PACK_MIME, key } },
      { e: 'content', id: 'p1', g: 'replica', k: backendId, v: replica },
      { e: 'content', id: contentId, g: 'thumbs', v: { grid: { pack: 'p1', offset: 0, length: 8 }, tint: '#102030' } },
    ])
    expect(pathsOf(w.storeOf(box))).toEqual(['.drive/thumbs/p1', 'a.png'])
    await purge(d.parts, ['f1'])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(d.library.view().contents.size).toBe(0)
  })

  test.for([
    ['another tab was at work and was closed', true, false],
    ['the connection was lost', false, false],
    ['the connection was lost before the pass', false, true],
  ] as const)('%s: they go a few minutes later', async ([, busy, before]) => {
    const w = storageWorld()
    let blocked = false
    const d = await w.device({
      locks: { run: (_, run) => run(), tryRun: async (_, run) => (busy && blocked ? null : run()) },
      files: files => ({ ...files, list: () => (!busy && blocked ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }),
    })
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [box])
    await purge(d.parts, ['f1'])
    blocked = true
    if (before) await d.library.sync()
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
    blocked = false
    await w.server.advance(5 * MINUTE)
    await d.library.sync()
    await d.fire(5 * MINUTE)
    expect(pathsOf(w.storeOf(box))).toEqual([])
  })

  test('only the five under way still go once the connection is lost, since nobody can tell what is at the other places by then', async () => {
    const w = storageWorld()
    let lost = false
    const d = await w.device({
      files: files => ({ ...files, list: () => (lost ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }),
    })
    const box = await d.storage.add(dav('Box', false))
    for (let index = 0; index < 8; index++) await d.addFile(`f${index}`, `${index}.txt`, `${index}`, [box])
    d.wraps.set(box, backend => ({
      ...backend,
      remove: async replica => {
        lost = true
        await backend.remove(replica)
      },
    }))
    await purge(d.parts, Array.from({ length: 8 }, (_, index) => `f${index}`))
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toHaveLength(3)
  })

  test('a file stored again under the name of one is left alone by a device still busy with the ones before it', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false))
    const ids = Array.from({ length: 10 }, (_, index) => `f${index}`)
    for (const id of ids) await d.addFile(id, `${id}.txt`, 'one', [box])
    await purge(d.parts, ids)
    await away.library.sync()
    const removing = hold()
    const begun: string[] = []
    away.wraps.set(box, backend => ({ ...backend, remove: async replica => {
      const count = begun.push(replica.locator)
      if (count === 5) removing.arrive()
      if (count <= 5) await removing.held
      await backend.remove(replica)
    } }))
    const passing = away.pass()
    await removing.arrived
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    const others = ids.filter(id => !begun.includes(`${id}.txt`))
    for (const id of others) await d.addFile(`new-${id}`, `${id}.txt`, 'one', [box])
    removing.release()
    await passing
    expect(pathsOf(w.storeOf(box))).toEqual(others.map(id => `${id}.txt`))
  })

  test('they go before the copies that a pass under way has still to make', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    for (let index = 0; index < 12; index++) await d.addFile(`f${index}`, `${index}.txt`, `text ${index}`, [FKN_BACKEND])
    await d.addFile('gone', 'gone.txt', 'gone', [box])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    let copies = 0
    let before = Infinity
    d.wraps.set(box, backend => ({
      ...backend,
      remove: async replica => {
        before = copies
        await backend.remove(replica)
      },
    }))
    d.wraps.set(mirror, backend => ({
      ...backend,
      put: async (...args) => {
        copies++
        if (copies === 1) await purge(d.parts, ['gone'])
        return backend.put(...args)
      },
    }))
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(copies).toBeGreaterThanOrEqual(12)
    expect(before).toBeLessThan(12)
  })

  test('a storage that is removed from Drive keeps its files, and Drive keeps nothing about them', async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false))
    await away.library.sync()
    await d.addFile('f1', 'a.txt', 'one', [box])
    w.storeOf(box).state.fail = 'unavailable'
    await purge(d.parts, ['f1'])
    await d.pass()
    await away.storage.remove(box)
    await d.library.sync()
    await sweepTrash(d.parts, 1)
    expect(d.library.view().contents.size).toBe(0)
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
  })
})

describe('a copy that no file names any more', () => {
  const setup = async () => {
    const w = storageWorld()
    const [d, away] = [await w.device(), await w.device()]
    const box = await d.storage.add(dav('Box', false, true))
    return { w, d, away, box, rename: (name: string) => createActions(d.library, { now: () => 2 }).rename('f1', name) }
  }

  test('that a renamed file had under its old name goes later when it cannot go at once', async () => {
    const { w, d, box, rename } = await setup()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    let out = true
    d.wraps.set(box, backend => ({
      ...backend,
      remove: replica => (out ? Promise.reject(platformError('unavailable', 'no')) : backend.remove(replica)),
    }))
    await rename('b.txt')
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt', 'b.txt'])
    out = false
    await w.server.advance(HOUR)
    await d.fire(HOUR)
    expect(pathsOf(w.storeOf(box))).toEqual(['b.txt'])
    expect(await d.read('b.txt')).toBe('one')
    expect([...d.library.view().contents.keys()]).toEqual(['c-f1'])
  })

  test('that Remove copies found on a storage that is out goes once it is back', async () => {
    const { w, d, box } = await setup()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    await d.storage.setMirror(box, false)
    w.storeOf(box).state.fail = 'unavailable'
    expect(await d.storage.evacuate(box)).toEqual({ removed: 1, kept: 0 })
    await d.pass()
    w.storeOf(box).state.fail = null
    await (await w.device()).pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(await d.read('a.txt')).toBe('one')
  })

  test.for([['makes', false], ['moves', true]] as const)('is not left by the second of two devices that %s one copy at once', async ([, moves]) => {
    const { w, d, away, box, rename } = await setup()
    await d.addFile('f1', 'a.txt', 'one', moves ? [FKN_BACKEND, box] : [FKN_BACKEND])
    if (moves) await rename('b.txt')
    await away.library.sync()
    const working = hold()
    const held = <T extends unknown[], R>(run: (...args: T) => Promise<R>) => async (...args: T): Promise<R> => {
      working.arrive()
      await working.held
      return run(...args)
    }
    away.wraps.set(box, backend => ({ ...backend, put: held(backend.put), move: async (...args) => {
      const moved = await backend.move!(...args)
      return held(async () => moved)()
    } }))
    d.wraps.set(box, backend => ({ ...backend, move: async (replica, place) => {
      if (moves) await working.arrived
      return backend.move!(replica, place)
    } }))
    const passing = away.pass()
    await working.arrived
    await d.pass()
    working.release()
    await passing
    const [path, ...others] = pathsOf(w.storeOf(box))
    expect(others).toEqual([])
    expect((await w.look()).view().contents.get('c-f1')?.replicas.find(each => each.backendId === box)?.locator).toBe(path)
  })

  // Neither has seen the copy of the other when it stores its own, and the first one has looked once more by then.
  test.for([['make', false], ['move', true]] as const)('is not left when two devices %s one in the same moment', async ([, moves]) => {
    const { w, box } = await setup()
    const [looking, stored] = [hold(), hold()]
    const d = await w.device({ recheck: () => {
      looking.arrive()
      return stored.held
    } })
    await d.addFile('f1', 'a.txt', 'one', moves ? [FKN_BACKEND, box] : [FKN_BACKEND])
    if (moves) await createActions(d.library, { now: () => 2 }).rename('f1', 'b.txt')
    let passing: Promise<void> | undefined
    const late = await w.device({ files: files => ({ ...files, list: async () => {
      const found = await files.list()
      if (passing) {
        await Promise.race([looking.arrived, passing])
        await w.server.advance(1)
      }
      return found
    } }) })
    const then = <A extends unknown[], R>(run: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      const made = await run(...args)
      passing ??= d.pass()
      return made
    }
    late.wraps.set(box, backend => ({ ...backend, put: then(backend.put), move: then(backend.move!) }))
    await late.pass()
    stored.release()
    await passing
    const named = (await w.look()).view().contents.get('c-f1')?.replicas.find(each => each.backendId === box)?.locator
    expect(pathsOf(w.storeOf(box))).toEqual([named])
  })

  test('is not left when another device ends the file in the same moment', async () => {
    const w = storageWorld()
    const away = await w.device()
    const d = await w.device({
      recheck: () => away.library.commit([{ e: 'file', id: 'f1', g: 'dead', v: true }, { e: 'content', id: 'c-f1', g: 'dead', v: true }]),
    })
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
  })

  test('is not looked for by a tab that slept meanwhile or whose look took long, since its name may be that of a new file', async () => {
    const w = storageWorld()
    const away = await w.device()
    let box = ''
    const d = await w.device({ recheck: async () => {
      if (pathsOf(w.storeOf(box)).includes('b.txt')) return
      await away.library.sync()
      await createActions(away.library, { now: () => 2 }).rename('f1', 'b.txt')
      await away.pass()
      await w.storeOf(box).store.put('a.txt', new Blob(['two']))
      await w.server.advance(3_000)
    } })
    box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await d.pass()
    expect([textAt(w.storeOf(box), 'a.txt'), textAt(w.storeOf(box), 'b.txt')]).toEqual(['two', 'one'])
  })

  // The storage takes the second file of a name for a newer version of the first.
  test('is told from the one that is named, though two devices stored both at one path', async () => {
    const { w, d, away, box } = await setup()
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    await away.library.sync()
    away.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
      await d.pass()
      await w.storeOf(box).store.remove('a.txt')
      return backend.put(...args)
    } }))
    await away.pass()
    expect(replicaOn(away.library, 'c-f1', box)?.locator).toBe('a.txt')
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
  })
})
