import type { Backend } from '../../src/backends/port'
import type { Library } from '../../src/library/library'

import { describe, expect, test } from 'vite-plus/test'

import { createCrawl } from '../../src/app/crawl'
import { createProviders } from '../../src/app/providers'
import { openContent } from '../../src/backends/open'
import { crawledFileId } from '../../src/domain/crawl'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { missingCopies } from '../../src/transfer/policy'
import { shareFile } from '../../src/transfer/reshare'
import { ACCOUNT, KEY } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from '../transfer/storage-rig'

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  const removed: Array<{ backendId: string, locator: string }> = []
  let crawlRef: ReturnType<typeof createCrawl> | null = null
  const crawl = createCrawl({
    ...d.parts,
    files: d.platform.files,
    status: d.storage.status,
    now: w.server.time,
  })
  crawlRef = crawl
  const providers = createProviders({
    ...d.parts,
    health: d.health,
    onRemoved: (backendId, locator) => {
      removed.push({ backendId, locator })
      crawlRef?.dropPath(backendId, locator)
    },
    adopt: crawl.adopt,
  })
  return { w, d, crawl, providers, removed }
}

describe('providers', () => {
  test('checking backs up to a provider and unchecking deletes the remote copy without reconciler re-upload', async () => {
    const { w, d, providers, removed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'report.txt', 'hello world', [FKN_BACKEND])
    const fknReplica = replicaOn(d.library, 'c-f1', FKN_BACKEND)
    expect(fknReplica).toBeDefined()

    await providers.set('f1', box, true)
    const boxReplica = replicaOn(d.library, 'c-f1', box)
    expect(boxReplica).toBeDefined()
    expect(w.storeOf(box).objects.has(boxReplica?.locator ?? '')).toBe(true)

    await providers.set('f1', FKN_BACKEND, false)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(removed).toEqual([{ backendId: FKN_BACKEND, locator: fknReplica?.locator ?? '' }])
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([FKN_BACKEND])
    expect(missingCopies(d.library.view())).toEqual([])

    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(await d.read('report.txt')).toBe('hello world')

    await providers.set('f1', FKN_BACKEND, true)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toBeUndefined()
  })

  test.for([['a file', false], ['a found file', true]] as const)('a storage that keeps a copy of %s and answers an error gets no more of them with each try', async ([, isFound]) => {
    const { w, d, providers } = await setup()
    const [box, nas] = [await d.storage.add(dav('Box', false)), await d.storage.add(dav('Nas', false))]
    await d.addFile('f1', 'film.mp4', 'a long film', [FKN_BACKEND])
    await w.storeOf(nas).store.put('film.mp4', new Blob(['a found film']))
    d.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
      await backend.put(...args)
      throw platformError('unavailable', 'PUT answered 504')
    } }))
    const copy = () => (isFound ? providers.adopt(nas, 'film.mp4', 1, box) : providers.set('f1', box, true))
    for (let tries = 0; tries < 5; tries++) await expect(copy()).rejects.toMatchObject({ code: 'unavailable' })
    expect(pathsOf(w.storeOf(box))).toEqual([expect.stringMatching(/^film \([\w-]{8}\)\.mp4$/), 'film.mp4'])
  })

  // In one tab the menu takes no click while a copy of the file is under way. Another tab does not know of it.
  test('a file switched off and on while another tab moves its copy has one that stays', async () => {
    const w = storageWorld()
    const [mover, clicked] = [await w.device({ seed: 'one browser' }), await w.device({ seed: 'one browser' })]
    const nas = await mover.storage.add(dav('Nas', false))
    await mover.addFile('f0', 'b.txt', 'other file', [nas])
    await mover.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, nas])
    await mover.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
    await clicked.library.sync()
    const [moving, stored, passed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    // The storage has made each copy, and its answer is still on the way.
    mover.wraps.set(nas, backend => ({ ...backend, move: async (...args) => {
      const moved = await backend.move!(...args)
      moving.resolve()
      await stored.promise
      return moved
    } }))
    clicked.wraps.set(nas, backend => ({ ...backend, put: async (...args) => {
      const answer = await backend.put(...args)
      stored.resolve()
      await passed.promise
      return answer
    } }))
    const passing = mover.pass().then(passed.resolve)
    await moving.promise
    const providers = createProviders(clicked.parts)
    await providers.set('f1', nas, false)
    await providers.set('f1', nas, true)
    await passing
    expect(textAt(w.storeOf(nas), replicaOn(clicked.library, 'c-f1', nas)!.locator)).toBe('one')
  })

  test.for([['a file', false], ['a found file', true]] as const)('%s that two tabs copy at once keeps the copy of one when the other drops its own', async ([, isFound]) => {
    const w = storageWorld()
    const [one, two] = [await w.device({ seed: 'one browser' }), await w.device({ seed: 'one browser' })]
    const [box, nas] = [await one.storage.add(dav('Box', false)), await one.storage.add(dav('Nas', false))]
    await w.storeOf(box).store.put('a.txt', new Blob(['one']))
    const crawlOf = ({ parts, platform, storage }: typeof one) => createCrawl({ ...parts, files: platform.files, status: storage.status, now: w.server.time })
    const id = await crawlOf(one).adopt(box, 'a.txt', 1, FKN_BACKEND)
    await one.addFile('f0', 'a.txt', 'other file', [nas])
    await two.library.sync()
    const copy = (device: typeof one) => (isFound ? crawlOf(device).adopt(box, 'a.txt', 1, nas) : createProviders(device.parts).set(id, nas, true))
    const [looked, dropped] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    // The first has looked for the last time, and the name of its copy is on its way while the second drops its own.
    const library: Library = { ...one.library, commit: async drafts => {
      looked.resolve()
      await dropped.promise
      return one.library.commit(drafts)
    } }
    two.wraps.set(nas, backend => ({ ...backend, put: async (...args) => {
      const stored = await backend.put(...args)
      await looked.promise
      await two.library.commit([{ e: 'file', id, g: 'trash', v: 1 }])
      return stored
    } }))
    const copying = copy({ ...one, parts: { ...one.parts, library } })
    await copy(two)
    dropped.resolve()
    await copying
    const node = one.library.view().nodes.get(id)
    expect(textAt(w.storeOf(nas), replicaOn(one.library, node && isFile(node) ? node.contentId : '', nas)!.locator)).toBe('one')
  })

  test('refuses removing the last remaining provider and keeps the remote copy intact', async () => {
    const { w, d, providers } = await setup()
    await d.addFile('f1', 'sole.txt', 'keep', [FKN_BACKEND])
    const before = w.server.objectUrls(ACCOUNT)

    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('at least one storage')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    expect(w.server.objectUrls(ACCOUNT)).toEqual(before)
  })

  test('refuses removing FKN when another device has made a link that this one has not heard of', async () => {
    const { w, d } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const away = await w.device()
    let commits = 0
    const library: Library = { ...d.library, commit: async drafts => {
      if (++commits === 1) await shareFile({ ...away.parts, now: w.server.time }, 'f1')
      return d.library.commit(drafts)
    } }
    await expect(createProviders({ ...d.parts, library }).set('f1', FKN_BACKEND, false)).rejects.toThrow('Stop sharing this file')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
  })

  test('refuses removing FKN when a live share exposes the content', async () => {
    const { d, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'shared.txt', 'public', [FKN_BACKEND, box])
    const fknReplica = replicaOn(d.library, 'c-f1', FKN_BACKEND)
    expect(fknReplica).toBeDefined()
    if (!fknReplica) return
    await d.library.commit([
      {
        e: 'share',
        id: 's1',
        g: 'info',
        v: {
          kind: 'folder',
          target: 'd1',
          name: 'Share',
          madeAt: 1,
          count: 1,
          manifest: { locator: fknReplica.locator, key: KEY },
          pack: null,
          exposed: [['c-f1', fknReplica.locator]],
        },
      },
    ])

    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('Stop sharing')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
  })

  test('serializes concurrent unchecks so the last remaining copy cannot be removed', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'race.txt', 'safe', [FKN_BACKEND, box])

    const [first, second] = await Promise.allSettled([providers.set('f1', box, false), providers.set('f1', FKN_BACKEND, false)])
    expect(first.status).toBe('fulfilled')
    expect(second.status).toBe('rejected')
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeDefined()
    const content = d.library.view().contents.get('c-f1')
    expect(content).toBeDefined()
    if (content) {
      const src = await openContent(d.backends(), content)
      expect(await new Response(src.read(0, 4)).text()).toBe('safe')
    }
  })

  test('leaves the last copy when another device has switched off the other', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const away = await w.device()
    await createProviders(away.parts).set('f1', box, false)
    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('at least one storage')
    await d.pass()
    expect(await d.read('a.txt')).toBe('one')
  })

  test('of two devices that switch off the last two copies at once, at least one is refused', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const away = await w.device()
    const ended = await Promise.allSettled([providers.set('f1', FKN_BACKEND, false), createProviders(away.parts).set('f1', box, false)])
    expect(ended.map(each => each.status)).toContain('rejected')
    for (const each of [d, away, d]) {
      await each.library.sync()
      await each.pass()
    }
    expect(await d.read('a.txt')).toBe('one')
  })

  // It is asked for after it was marked here and before the look at that, and the third looks while this one lets go.
  test('a copy that a second device asks for again stays, though a third one switches off the other', async () => {
    const { w, d } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const [second, third] = [await w.device(), await w.device()]
    let [syncs, commits] = [0, 0]
    const library: Library = {
      ...d.library,
      sync: async () => {
        if (++syncs === 2) await createProviders(second.parts).set('f1', box, true)
        return d.library.sync()
      },
      commit: async drafts => {
        if (++commits === 2) await createProviders(third.parts).set('f1', FKN_BACKEND, false)
        return d.library.commit(drafts)
      },
    }
    await createProviders({ ...d.parts, library }).set('f1', box, false).catch(() => {})
    for (const each of [d, second, third, d]) {
      await each.library.sync()
      await each.pass()
    }
    expect(await d.read('a.txt')).toBe('one')
  })

  test('a copy that is still there though it is switched off is switched on again as it is', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    await d.library.commit([{ e: 'content', id: 'c-f1', g: 'omit', k: box, v: true }])
    await providers.set('f1', box, true)
    expect(d.library.view().contents.get('c-f1')?.omitted).toBeUndefined()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
  })

  test('nothing is switched off while it cannot be seen what other devices did', async () => {
    const { w, d } = await setup()
    let out = false
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const away = await w.device({ files: files => ({ ...files, list: () => (out ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }) })
    out = true
    await expect(createProviders(away.parts).set('f1', box, false)).rejects.toThrow('Storage cannot be reached.')
    const { omitted, replicas } = away.library.view().contents.get('c-f1')!
    expect([omitted, replicas.map(({ backendId }) => backendId).sort()]).toEqual([undefined, [FKN_BACKEND, box].sort()])
  })

  test('a copy that another device made on storage while it was removed from Drive is none that stays', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
    const away = await w.device()
    await d.storage.remove(box)
    await away.library.commit([{ e: 'content', id: 'c-f1', g: 'replica', k: box, v: { locator: 'a.txt', encrypted: false, storedSize: 3 } }])
    await d.library.sync()
    await expect(providers.set('f1', FKN_BACKEND, false)).rejects.toThrow('at least one storage')
    expect(await d.read('a.txt')).toBe('one')
  })

  test('one switched off without a connection is looked at again once there is one, and stays when it is the last', async () => {
    const { w, d, providers } = await setup()
    let out = false
    const cut = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A): Promise<R> =>
      (out ? Promise.reject(platformError('unavailable', 'offline')) : call(...args))
    const box = await d.storage.add(dav('Box', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const phone = await w.device({ files: files => ({ ...files, list: cut(files.list), write: cut(files.write) }) })
    out = true
    const refused = expect(createProviders(phone.parts).set('f1', box, false)).rejects.toThrow('at least one storage')
    await providers.set('f1', FKN_BACKEND, false)
    out = false
    await phone.library.sync()
    await refused
    await phone.pass()
    await d.library.sync()
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([FKN_BACKEND])
    expect(await d.read('a.txt')).toBe('one')
  })

  test('a copy switched off goes though the tab is closed at once, but not one that another file has too', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', false))
    for (const id of ['f1', 'f2']) await d.addFile(id, `${id}.txt`, 'one', [FKN_BACKEND, box])
    const { locator, encrypted, storedSize } = replicaOn(d.library, 'c-f2', box)!
    await d.addFile('f3', 'f2.txt', 'one', [FKN_BACKEND])
    await d.library.commit([{ e: 'content', id: 'c-f3', g: 'replica', k: box, v: { locator, encrypted, storedSize } }])
    for (const id of ['f1', 'f2']) await providers.set(id, box, false)
    d.library.close()
    await (await w.device()).pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['f2.txt'])
  })

  test('keeps remote bytes and library state intact when library commit rejects', async () => {
    const { w, d, providers, removed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'commit-fail.txt', 'stay', [FKN_BACKEND, box])
    const boxLocator = replicaOn(d.library, 'c-f1', box)?.locator
    let remoteRemoved = false
    d.wraps.set(box, (backend: Backend) => ({
      ...backend,
      remove: async replica => {
        remoteRemoved = true
        return backend.remove(replica)
      },
    }))
    const originalCommit = d.library.commit
    d.library.commit = () => Promise.reject(new Error('offline'))

    await expect(providers.set('f1', box, false)).rejects.toThrow('offline')
    d.library.commit = originalCommit
    expect(remoteRemoved).toBe(false)
    expect(w.storeOf(box).objects.has(boxLocator ?? '')).toBe(true)
    expect(replicaOn(d.library, 'c-f1', box)).toBeDefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toBeUndefined()
    expect(removed).toEqual([])
  })

  test('a copy switched off while its storage is out stays switched off, and goes once the storage is back', async () => {
    const { w, d, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'err.txt', 'stay', [FKN_BACKEND, box])
    d.wraps.set(box, (backend: Backend) => ({
      ...backend,
      remove: () => Promise.reject(platformError('unavailable', 'offline')),
    }))

    await providers.set('f1', box, false)
    expect(replicaOn(d.library, 'c-f1', box)).toBeUndefined()
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([box])
    expect(missingCopies(d.library.view())).toEqual([])
    expect(pathsOf(w.storeOf(box))).toHaveLength(1)
    d.wraps.delete(box)
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(await d.read('err.txt')).toBe('stay')
  })

  test('view publishes in-flight set and adopt updates, keeps snapshot reference stable, and clears on rejection', async () => {
    const { w, d, crawl, providers } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'report.txt', 'hello', [FKN_BACKEND])
    w.storeOf(box).objects.set('ext.txt', { bytes: new TextEncoder().encode('external'), modified: 1_700_000_000_000 })
    await crawl.refresh(box)

    const holdPut = () => {
      let arrive = () => {}
      let release = () => {}
      const arrived = new Promise<void>(resolve => {
        arrive = resolve
      })
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      return { arrive, release, arrived, held }
    }

    const boxHold = holdPut()
    d.wraps.set(box, backend => ({
      ...backend,
      put: async (data, options) => {
        boxHold.arrive()
        await boxHold.held
        return backend.put(data, options)
      },
    }))

    const fknHold = holdPut()
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      put: async () => {
        fknHold.arrive()
        await fknHold.held
        throw platformError('unavailable', 'offline')
      },
    }))

    const initial = providers.view()
    expect(initial).toEqual([])
    expect(providers.view()).toBe(initial)

    const snapshots: Array<ReturnType<typeof providers.view>> = []
    const unsub = providers.subscribe(() => snapshots.push(providers.view()))

    const pendingSet = providers.set('f1', box, true)
    expect(providers.view()).toEqual([{ rowId: 'f1', contentId: 'c-f1', name: 'report.txt', backendId: box, enabled: true }])
    await boxHold.arrived
    expect(providers.view()).toHaveLength(1)
    boxHold.release()
    await pendingSet
    expect(providers.view()).toEqual([])
    expect(snapshots).toHaveLength(2)

    const pendingAdopt = providers.adopt(box, 'ext.txt', 1_700_000_000_000, FKN_BACKEND)
    expect(providers.view()).toEqual([
      { rowId: crawledFileId(box, 'ext.txt'), contentId: null, name: 'ext.txt', backendId: FKN_BACKEND, enabled: true },
    ])
    await fknHold.arrived
    fknHold.release()
    await expect(pendingAdopt).rejects.toThrow('offline')
    expect(providers.view()).toEqual([])
    unsub()
    crawl.close()
    providers.close()
  })

  test('two back-to-back toggles on the same file both stay visible in view while queued/in-flight and clear when both settle', async () => {
    const { d, providers, crawl } = await setup()
    const box1 = await d.storage.add(dav('Box 1', true))
    const box2 = await d.storage.add(dav('Box 2', true))
    await d.addFile('f1', 'queued.txt', 'hello', [FKN_BACKEND])

    let arriveFirst = () => {}
    let releaseFirst = () => {}
    const firstArrived = new Promise<void>(resolve => {
      arriveFirst = resolve
    })
    const firstHeld = new Promise<void>(resolve => {
      releaseFirst = resolve
    })
    d.wraps.set(box1, backend => ({
      ...backend,
      put: async (data, options) => {
        arriveFirst()
        await firstHeld
        return backend.put(data, options)
      },
    }))

    const first = providers.set('f1', box1, true)
    const second = providers.set('f1', box2, true)
    await firstArrived

    expect(providers.view()).toEqual([
      { rowId: 'f1', contentId: 'c-f1', name: 'queued.txt', backendId: box1, enabled: true },
      { rowId: 'f1', contentId: 'c-f1', name: 'queued.txt', backendId: box2, enabled: true },
    ])

    releaseFirst()
    await Promise.all([first, second])
    expect(providers.view()).toEqual([])
    crawl.close()
    providers.close()
  })
})
