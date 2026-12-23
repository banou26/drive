import type { Listed } from '../../src/app/listed'
import type { Backend } from '../../src/backends/port'
import type { FileNode, Id } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { pathOf } from '../../src/domain/tree'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { missingCopies } from '../../src/transfer/policy'
import { purge } from '../../src/transfer/purge'
import { shareFile } from '../../src/transfer/reshare'
import { folder } from '../library/helpers'
import { turns } from '../transfer/random'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const FILES = { 'a.txt': 'one', 'trip/b.txt': 'two', 'trip/day 1/c.txt': 'three', 'trips/d.txt': 'four' }

/** A device with storage that holds `files`, once Drive has listed them. */
const setup = async (files: Record<string, string> = FILES) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const store = w.storeOf(nas)
  for (const [path, text] of Object.entries(files)) await store.store.put(path, new Blob([text]))
  const rig = listedOn(w, d)
  await rig.crawl.refresh(nas)
  let scans = 0
  d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async at => {
    if (at === undefined) scans++
    return backend.crawl!.list(at)
  } } }))
  const at = (path: string, isFolder = false): Listed => ({ backendId: nas, path, folder: isFolder })
  const listing = () => (rig.crawl.view().byBackend.get(nas)?.entries ?? []).map(({ path }) => path).sort()
  const contentOf = (id: Id | undefined) => {
    const node = d.library.view().nodes.get(id ?? '')
    return node && isFile(node) ? d.library.view().contents.get(node.contentId) : undefined
  }
  const pathOfNode = (id: Id) => pathOf(d.library.view(), id).map(({ name }) => name).join('/')
  return { w, d, nas, store, at, listing, contentOf, pathOfNode, scans: () => scans, ...rig }
}

/** What the storage does before its answer to one of the calls that change files there. */
const changing = (backend: Backend, call: 'move' | 'copy' | 'remove', before: (path: string) => unknown): Backend => {
  const crawl = backend.crawl!
  return { ...backend, crawl: { ...crawl, [call]: async (...args: [string, never, never]) => {
    await before(args[0])
    return crawl[call](...args)
  } } }
}

describe('on the storage itself', () => {
  test('a file is renamed and moved there, and the list follows without another scan', async () => {
    const { store, listed, listing, at, scans, d } = await setup()
    await listed.rename([at('a.txt')], 'new.txt')
    await listed.move([at('new.txt')], { path: 'trip/day 1' })
    await listed.move([at('trip/b.txt')], { path: '' })
    const after = ['b.txt', 'trip/day 1/c.txt', 'trip/day 1/new.txt', 'trips/d.txt']
    expect([pathsOf(store), listing()]).toEqual([after, after])
    expect(textAt(store, 'trip/day 1/new.txt')).toBe('one')
    expect([scans(), d.library.view().nodes.size]).toEqual([0, 0])
  })

  test.for([['one by one', false], ['by a service that moves folders', true]] as const)('a folder goes with all it holds, %s', async ([, isNative]) => {
    const { d, nas, store, listed, listing, at } = await setup()
    const moved: string[][] = []
    const wrap = d.wraps.get(nas)!
    if (isNative) {
      d.wraps.set(nas, backend => {
        const { crawl, ...rest } = wrap(backend)
        return { ...rest, crawl: { ...crawl!, moveFolder: async (from, to) => {
          moved.push([from, to])
          for (const path of pathsOf(store).filter(each => each.startsWith(`${from}/`))) await crawl!.move(path, `${to}${path.slice(from.length)}`, store.objects.get(path)!.bytes.length)
        } } }
      })
    }
    await listed.rename([at('trip', true)], 'journey')
    await listed.move([at('journey', true)], { path: 'trips' })
    const after = ['a.txt', 'trips/d.txt', 'trips/journey/b.txt', 'trips/journey/day 1/c.txt']
    expect([pathsOf(store), listing()]).toEqual([after, after])
    expect(moved).toEqual(isNative ? [['trip', 'journey'], ['journey', 'trips/journey']] : [])
  })

  test('nothing goes over another file, and what went wrong is said in one line', async () => {
    const { store, listed, listing, at, scans } = await setup()
    await expect(listed.rename([at('trip/b.txt'), at('trip/day 1/c.txt')], 'b.txt')).resolves.toBeUndefined()
    await expect(listed.move([at('trip/b.txt')], { path: 'trip/day 1' })).rejects.toThrow('"b.txt" is already there.')
    expect(scans()).toBe(1)
    await expect(listed.move([at('trip/b.txt'), at('a.txt'), at('trip/day 1/b.txt')], { path: 'trip/day 1' })).rejects.toThrow('"b.txt" is already there.')
    expect(pathsOf(store)).toEqual(['trip/b.txt', 'trip/day 1/a.txt', 'trip/day 1/b.txt', 'trips/d.txt'])
    expect(listing()).toEqual(pathsOf(store))
    await expect(listed.move([at('trip', true)], { path: 'trip/day 1' })).rejects.toThrow('A folder cannot go inside itself.')
    await expect(listed.move([at('trip/b.txt')], { path: 'gone' })).rejects.toThrow('That folder is gone.')
    await expect(listed.rename([at('trip/b.txt')], ' ')).rejects.toThrow('That name cannot be used.')
    await expect(listed.rename([at('trip/b.txt')], '..')).rejects.toThrow('That name cannot be used.')
    expect(textAt(store, 'trip/b.txt')).toBe('two')
  })

  test('a file that was changed or removed there meanwhile is left alone, and the list is made anew', async () => {
    const { store, listed, listing, at, crawl, nas } = await setup()
    await store.store.put('a.txt', new Blob(['newer']))
    await store.store.remove('trip/b.txt')
    await expect(listed.remove([at('a.txt')])).rejects.toThrow('"a.txt" has changed or is gone.')
    await crawl.refresh(nas)
    expect(listing()).toEqual(['a.txt', 'trip/day 1/c.txt', 'trips/d.txt'])
    await store.store.put('trip/day 1/c.txt', new Blob(['other']))
    await store.store.put('trips/d.txt', new Blob(['other text']))
    await expect(listed.move([at('trip/day 1/c.txt'), at('trips/d.txt')], { path: '' })).rejects.toThrow('"d.txt" has changed or is gone.')
    await store.store.put('a.txt', new Blob(['newest']))
    await store.store.put('c.txt', new Blob(['newest']))
    await expect(listed.remove([at('a.txt'), at('trips/d.txt'), at('c.txt')])).rejects.toThrow('2 of 3 items could not be changed.')
    expect(pathsOf(store)).toEqual(['a.txt', 'c.txt'])
  })

  test('one that another device made a file of Drive of is left where that has it', async () => {
    const { w, d, nas, store, crawl, listed, listing, at } = await setup()
    const other = listedOn(w, await w.device())
    const changes = [
      (item: Listed) => listed.rename([item], 'new.txt'),
      (item: Listed) => listed.move([item], { path: 'trip/day 1' }),
      (item: Listed) => listed.move([item], { path: 'Mine', id: null }),
      (item: Listed) => listed.copy(item),
      (item: Listed) => listed.remove([item]),
    ]
    for (const [index, change] of changes.entries()) {
      const path = `${index}.txt`
      // What failed before this has started a scan, which has not seen the next file.
      await crawl.refresh(nas)
      await store.store.put(path, new Blob([path]))
      for (const each of [other.crawl, crawl]) await each.refresh(nas)
      await other.listed.take([at(path)])
      expect(listing()).toContain(path)
      await expect(change(at(path))).rejects.toThrow(`"${path}" has changed or is gone.`)
      expect([textAt(store, path), listing().includes(path)]).toEqual([path, false])
    }
    expect(d.library.view().nodes.size).toBe(changes.length)
  })

  test('a copy lies beside the file under a name that is free', async () => {
    const { store, listed, listing, at } = await setup({ 'x/a.txt': 'one', 'x/README': 'two' })
    await listed.copy(at('x/a.txt'))
    await listed.copy(at('x/a.txt'))
    await listed.copy(at('x/README'))
    const after = ['x/README', 'x/README (copy)', 'x/a (copy 2).txt', 'x/a (copy).txt', 'x/a.txt']
    expect([pathsOf(store), listing()]).toEqual([after, after])
    expect(textAt(store, 'x/a (copy 2).txt')).toBe('one')
  })

  test('a folder is deleted file by file, so what Drive has not shown stays', async () => {
    const { store, listed, listing, at } = await setup()
    await store.store.put('trip/new.txt', new Blob(['since the scan']))
    await listed.remove([at('trip', true), at('a.txt')])
    expect(listing()).toEqual(['trips/d.txt'])
    expect(pathsOf(store)).toEqual(['trip/new.txt', 'trips/d.txt'])
  })

  test('a folder that holds copies of Drive is not moved by the service', async () => {
    const { d, nas, listed, listing, at, store } = await setup()
    await d.library.commit(folder('f', 'trip'))
    await d.addFile('f1', 'mine.txt', 'mine', [nas], 'f')
    const wrap = d.wraps.get(nas)!
    d.wraps.set(nas, backend => ({ ...wrap(backend), crawl: { ...wrap(backend).crawl!, moveFolder: () => Promise.reject(new Error('moved')) } }))
    await expect(listed.rename([at('trip', true)], 'journey')).rejects.toThrow('Drive keeps its own files in "trip".')
    expect(pathsOf(store)).toContain('trip/mine.txt')
    expect(listing()).toEqual(Object.keys(FILES).sort())
  })

  test('nor is one that holds the folder of Drive at a service', async () => {
    const w = storageWorld()
    const d = await w.device()
    const site = await d.storage.add({ kind: 'site', name: 'Site', provider: 'google-drive', jar: 'persistent', folder: 'Apps/FKN Drive', encrypted: true, mirror: false })
    const { listed } = listedOn(w, d)
    d.wraps.set(site, backend => ({ ...backend, crawl: { ...backend.crawl!, moveFolder: () => Promise.reject(new Error('moved')) } }))
    await expect(listed.rename([{ backendId: site, path: 'Apps', folder: true }], 'Tools')).rejects.toThrow('Drive keeps its own files in "Apps".')
    await expect(listed.rename([{ backendId: site, path: 'App', folder: true }], 'Tools')).rejects.toThrow('moved')
  })

  test('nor is one that is the folder of another storage', async () => {
    const { d, nas, listed, at } = await setup()
    d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, moveFolder: () => Promise.reject(new Error('moved')) } }))
    await expect(listed.rename([at('trip', true)], 'journey')).rejects.toThrow('moved')
    await d.storage.add(dav('Nas/trip', true))
    await expect(listed.rename([at('trip', true)], 'journey')).rejects.toThrow('Drive keeps its own files in "trip".')
  })

  test('a name that stays the same asks nothing of the storage', async () => {
    const { d, nas, listed, at } = await setup()
    d.wraps.set(nas, backend => changing(backend, 'move', () => Promise.reject(new Error('moved'))))
    await listed.rename([at('a.txt')], 'a.txt')
    await listed.rename([at('trip', true)], 'trip')
    await listed.move([at('trip/b.txt')], { path: 'trip' })
  })

  test('a move can be undone, and leaves what was in the folder before', async () => {
    const { store, listed, listing, at } = await setup({ ...FILES, 'trips/trip/b.txt': 'other', 'trips/trip/e.txt': 'five' })
    const undo = await listed.move([at('a.txt')], { path: 'trip' })
    await undo!()
    expect(textAt(store, 'a.txt')).toBe('one')
    await expect(listed.move([at('trip', true)], { path: 'trips' })).rejects.toThrow('"b.txt" is already there.')
    await store.store.remove('trips/trip/b.txt')
    await listed.move([at('trips/trip/day 1', true)], { path: 'trip' })
    const back = await listed.move([at('trip', true)], { path: 'trips' })
    expect(pathsOf(store)).toEqual(['a.txt', 'trips/d.txt', 'trips/trip/b.txt', 'trips/trip/day 1/c.txt', 'trips/trip/e.txt'])
    await back!()
    expect(pathsOf(store)).toEqual(['a.txt', 'trip/b.txt', 'trip/day 1/c.txt', 'trips/d.txt', 'trips/trip/e.txt'])
    expect(listing()).toEqual(pathsOf(store))
  })

  test('one command waits for the one before it on the same storage', async () => {
    const { d, nas, store, listed, at } = await setup()
    const [arrived, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const opened: string[] = []
    d.wraps.set(nas, backend => {
      const { crawl, ...rest } = changing(backend, 'move', async () => {
        arrived.resolve()
        await held.promise
      })
      return { ...rest, crawl: { ...crawl!, open: path => {
        opened.push(path)
        return crawl!.open(path)
      } } }
    })
    const moving = listed.rename([at('a.txt')], 'b.txt')
    await arrived.promise
    const taking = listed.take([at('a.txt')])
    await turns(50)
    expect(opened).toEqual([])
    held.resolve()
    await moving
    await expect(taking).rejects.toThrow('"a.txt" has changed or is gone.')
    expect(pathsOf(store)).toContain('b.txt')
    expect(d.library.view().nodes.size).toBe(0)
  })
})

describe('taken over by Drive', () => {
  test('a file with a star is one of Drive in its own folders, and no storage gets a copy of it', async () => {
    const { d, nas, store, crawl, listed, listing, at, contentOf, pathOfNode } = await setup()
    const box = await d.storage.add(dav('Box', true, true))
    store.objects.get('trip/day 1/c.txt')!.modified = 1_600_000_000_000
    await crawl.refresh(nas)
    const [id] = await listed.take([at('trip/day 1/c.txt')], { starred: true })
    expect(pathOfNode(id!)).toBe('trip/day 1/c.txt')
    expect(d.library.view().nodes.get(id!)).toMatchObject({ starred: true, modifiedAt: 1_600_000_000_000 })
    expect(contentOf(id)).toMatchObject({ size: 5, replicas: [{ backendId: nas, locator: 'trip/day 1/c.txt', encrypted: false, storedSize: 5 }] })
    expect(contentOf(id)!.omitted!.toSorted()).toEqual([box, FKN_BACKEND].toSorted())
    expect(listing()).toEqual(['a.txt', 'trip/b.txt', 'trips/d.txt'])
    await d.pass()
    expect([missingCopies(d.library.view()), pathsOf(store)]).toEqual([[], Object.keys(FILES).sort()])
    expect(await d.read('c.txt')).toBe('three')
  })

  test('it is the file as it is now, and so is what a folder holds', async () => {
    const { d, store, listed, at, contentOf, pathOfNode } = await setup()
    await store.store.put('a.txt', new Blob(['one, two']))
    const [id] = await listed.take([at('a.txt')])
    expect(contentOf(id)!.size).toBe(8)
    await store.store.put('trip/new.txt', new Blob(['since the scan']))
    await d.library.commit(folder('f', 'Mine'))
    expect(await listed.move([at('trip', true)], { path: 'Mine', id: 'f' })).toBeNull()
    expect([...d.library.view().nodes.values()].filter(isFile).map(node => pathOfNode(node.id)).sort())
      .toEqual(['Mine/trip/b.txt', 'Mine/trip/day 1/c.txt', 'Mine/trip/new.txt', 'a.txt'])
  })

  test('a folder is taken without the copies that Drive has in it', async () => {
    const { d, nas, listed, at, pathOfNode } = await setup()
    await d.library.commit([...folder('f', 'Mine'), ...folder('t', 'trip')])
    await d.addFile('f1', 'mine.txt', 'mine', [nas], 't')
    await listed.move([at('trip', true)], { path: 'Mine', id: 'f' })
    expect([...d.library.view().nodes.values()].filter(isFile).map(node => pathOfNode(node.id)).sort())
      .toEqual(['Mine/trip/b.txt', 'Mine/trip/day 1/c.txt', 'trip/mine.txt'])
  })

  test('it has a name that a file of Drive can have, and stays where it is', async () => {
    const long = `${'x'.repeat(300)}.txt`
    const { d, listed, at, contentOf, pathOfNode } = await setup({ ' my trip / plan.txt ': 'north', [long]: 'long' })
    const [plan, other] = await listed.take([at(' my trip / plan.txt '), at(long)])
    expect([pathOfNode(plan!), pathOfNode(other!)]).toEqual(['my trip/plan.txt', 'x'.repeat(255)])
    expect([contentOf(plan), contentOf(other)].map(content => content!.replicas[0]!.locator)).toEqual([' my trip / plan.txt ', long])
    expect(await d.read('plan.txt')).toBe('north')
  })

  test('a second time it is the same file, and the folders of the first are used again', async () => {
    const { d, listed, at, pathOfNode } = await setup()
    const [first] = await listed.take([at('trip/b.txt')])
    const [again, other] = await listed.take([at('trip/b.txt'), at('trip/day 1/c.txt')], { starred: true })
    expect(again).toBe(first)
    expect([pathOfNode(other!), d.library.view().nodes.get(first!)?.starred]).toEqual(['trip/day 1/c.txt', true])
    expect([...d.library.view().nodes.values()].filter(node => !isFile(node)).map(({ name }) => name).sort()).toEqual(['day 1', 'trip'])
  })

  test('a copy that failed leaves the file with its original, which a second try copies', async () => {
    const { w, d, nas, copyTo, contentOf } = await setup()
    const box = await d.storage.add(dav('Box', false))
    w.storeOf(box).state.fail = 'unavailable'
    await expect(copyTo(nas, 'a.txt', box)).rejects.toMatchObject({ code: 'unavailable' })
    expect(await d.read('a.txt')).toBe('one')
    w.storeOf(box).state.fail = null
    const id = await copyTo(nas, 'a.txt', box)
    expect([...d.library.view().nodes.values()].filter(isFile)).toHaveLength(1)
    expect(contentOf(id)!.replicas.map(({ backendId }) => backendId).sort()).toEqual([box, nas].sort())
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('one')
  })

  test('moved into a folder that only Drive has, it goes to every storage of the settings, and then the original goes', async () => {
    const { w, d, nas, store, listed, listing, at, contentOf, pathOfNode } = await setup()
    const box = await d.storage.add(dav('Box', false, true))
    await d.library.commit(folder('f', 'Mine'))
    w.storeOf(box).state.fail = 'unavailable'
    await listed.move([at('a.txt'), at('trip', true)], { path: 'Mine', id: 'f' })
    const ids = [...d.library.view().nodes.values()].filter(isFile).map(({ id }) => id)
    expect(ids.map(pathOfNode).sort()).toEqual(['Mine/a.txt', 'Mine/trip/b.txt', 'Mine/trip/day 1/c.txt'])
    expect(listing()).toEqual(['trips/d.txt'])
    await d.pass()
    expect(ids.every(id => replicaOn(d.library, contentOf(id)!.id, FKN_BACKEND))).toBe(true)
    expect(pathsOf(store)).toEqual(Object.keys(FILES).sort())
    w.storeOf(box).state.fail = null
    await w.server.advance(60 * 60_000)
    await d.pass()
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['Mine/a.txt', 'Mine/trip/b.txt', 'Mine/trip/day 1/c.txt'])
    expect(pathsOf(store)).toEqual(['trips/d.txt'])
    expect(ids.map(id => contentOf(id)!.replicas.map(({ backendId }) => backendId).sort())).toEqual(ids.map(() => [FKN_BACKEND, box].sort()))
    expect(ids.flatMap(id => contentOf(id)!.omitted ?? [])).toEqual([])
    expect(await d.read('c.txt')).toBe('three')
    expect(nas).not.toBe(box)
  })

  test('of files from two storages one goes to the folder on its own, and the other one into that of Drive', async () => {
    const { w, d, store, listed, crawl, at, pathOfNode } = await setup()
    const box = await d.storage.add(dav('Box', false))
    await w.storeOf(box).store.put('box.txt', new Blob(['from the box']))
    await crawl.refresh(box)
    await d.library.commit(folder('t', 'trip'))
    expect(await listed.move([at('a.txt'), { backendId: box, path: 'box.txt', folder: false }], { path: 'trip', id: 't' })).toBeNull()
    expect(pathsOf(store)).toEqual(['trip/a.txt', 'trip/b.txt', 'trip/day 1/c.txt', 'trips/d.txt'])
    expect([...d.library.view().nodes.values()].filter(isFile).map(({ id }) => pathOfNode(id))).toEqual(['trip/box.txt'])
    await expect(listed.move([at('trips/d.txt'), { backendId: box, path: 'box.txt', folder: false }], { path: 'trip' })).rejects.toThrow('That folder is gone.')
    expect(pathsOf(store)).toContain('trips/d.txt')
  })

  test('moved into one where the settings keep the files on that very storage, it goes to its new place there', async () => {
    const { d, nas, store, listed, at, contentOf } = await setup()
    await d.storage.setPrimary(nas)
    await d.library.commit(folder('f', 'Mine'))
    await listed.move([at('trip/b.txt')], { path: 'Mine', id: 'f' })
    await d.pass()
    await d.pass()
    expect(pathsOf(store)).toEqual(['Mine/b.txt', 'a.txt', 'trip/day 1/c.txt', 'trips/d.txt'])
    const [node] = [...d.library.view().nodes.values()].filter(isFile)
    expect(contentOf(node!.id)!.replicas).toMatchObject([{ backendId: nas, locator: 'Mine/b.txt' }])
  })

  test('one that was changed after it was moved into Drive stays where it was, and is listed again', async () => {
    const { w, d, nas, store, crawl, listed, listing, at } = await setup()
    await d.library.commit(folder('f', 'Mine'))
    await listed.move([at('a.txt')], { path: 'Mine', id: 'f' })
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
      const stored = await backend.put(...args)
      await store.store.put('a.txt', new Blob(['one, and more']))
      return stored
    } }))
    await d.pass()
    await w.server.advance(60 * 60_000)
    await d.pass()
    expect(textAt(store, 'a.txt')).toBe('one, and more')
    expect(await d.read('a.txt')).toBe('one')
    await crawl.refresh(nas)
    expect(listing()).toContain('a.txt')
  })

  test('two devices that take the same file at once have two of it, and deleting one leaves the bytes to the other', async () => {
    const { w, d, nas, store, copyTo } = await setup()
    const other = await w.device()
    const [mine, theirs] = await Promise.all([copyTo(nas, 'a.txt', FKN_BACKEND), listedOn(w, other).copyTo(nas, 'a.txt', FKN_BACKEND)])
    await Promise.all([d.library.sync(), other.library.sync()])
    expect(theirs).not.toBe(mine)
    await purge(d.parts, [theirs])
    await d.pass()
    await d.pass()
    expect(textAt(store, 'a.txt')).toBe('one')
    expect(await d.read('a.txt')).toBe('one')
  })
})

describe('changed by the person later, on their storage', () => {
  /** The file `id` as Drive opens it. */
  const setupTaken = async () => {
    const rig = await setup()
    const [id] = await rig.listed.take([rig.at('a.txt')], { starred: true })
    const change = async (text: string) => {
      await rig.store.store.put('a.txt', new Blob([text]))
      await rig.crawl.refresh(rig.nas)
      await rig.d.library.commit([])
    }
    return { ...rig, id: id!, change }
  }

  test('a file that Drive has nowhere else goes on with what is there now', async () => {
    const { d, store, id, change, contentOf, listing } = await setupTaken()
    const before = contentOf(id)!
    await change('one, two')
    expect(contentOf(id)).toMatchObject({ size: 8, omitted: before.omitted })
    expect(contentOf(id)!.id).not.toBe(before.id)
    expect(await d.read('a.txt')).toBe('one, two')
    await change('one, two, three')
    expect(await d.read('a.txt')).toBe('one, two, three')
    await d.pass()
    await d.pass()
    expect(textAt(store, 'a.txt')).toBe('one, two, three')
    expect([...d.library.view().contents.keys()]).toEqual([contentOf(id)!.id])
    expect(listing()).not.toContain('a.txt')
    expect(d.library.view().nodes.get(id)?.starred).toBe(true)
  })

  test('its link opens what it did when it was made', async () => {
    const { w, d, id, change, contentOf } = await setupTaken()
    await shareFile({ ...d.parts, now: w.server.time }, id)
    const { linkCopy } = d.library.view().nodes.get(id) as FileNode
    await change('one, two')
    await change('one, two, three')
    await d.pass()
    await w.server.advance(60 * 60_000)
    await d.pass()
    expect(await d.read('a.txt')).toBe('one, two, three')
    expect(contentOf(id)!.replicas).toHaveLength(1)
    const copy = d.library.view().contents.get(linkCopy!)!
    const source = await d.fkn.open(copy.replicas[0]!, copy.key)
    expect(await new Response(source.read(0, source.size)).text()).toBe('one')
    await purge(d.parts, [id])
    await d.pass()
    await d.pass()
    expect(d.library.view().contents.size).toBe(0)
  })

  test('a try from before the change that arrives late does no harm', async () => {
    const { w, d, id, nas, change, providers, contentOf } = await setupTaken()
    const box = await d.storage.add(dav('Box', false))
    await w.storeOf(box).store.put('a.txt', new Blob(['taken']))
    let arrive: (() => Promise<unknown>) | null = null
    d.wraps.set(box, backend => ({ ...backend, put: async (data, options) => {
      if (arrive) return backend.put(data, options)
      const bytes = await new Response((data as { stream: ReadableStream<Uint8Array> }).stream).blob()
      arrive = () => backend.put(bytes, options)
      throw platformError('unavailable', 'PUT answered 504')
    } }))
    await expect(providers.set(id, box, true)).rejects.toMatchObject({ code: 'unavailable' })
    await change('new and longer')
    await providers.set(id, box, true)
    await arrive!()
    const copy = replicaOn(d.library, contentOf(id)!.id, box)!
    expect(textAt(w.storeOf(box), copy.locator)).toBe('new and longer')
    expect(replicaOn(d.library, contentOf(id)!.id, nas)).toBeDefined()
  })

  test('it is not copied before Drive has seen the change', async () => {
    const { w, d, id, store, change, providers, contentOf } = await setupTaken()
    const box = await d.storage.add(dav('Box', false))
    await store.store.put('a.txt', new Blob(['one, two']))
    await expect(providers.set(id, box, true)).rejects.toMatchObject({ code: 'not-found' })
    expect([pathsOf(w.storeOf(box)), contentOf(id)!.replicas.length]).toEqual([[], 1])
    await change('one, two')
    await providers.set(id, box, true)
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('one, two')
  })

  test('one that has another copy by then keeps it, and so does one that came during the scan', async () => {
    const { w, d, id, nas, store, crawl, change, providers, contentOf } = await setupTaken()
    const box = await d.storage.add(dav('Box', false))
    await providers.set(id, box, true)
    const { id: content } = contentOf(id)!
    await change('one, two')
    expect([contentOf(id)!.id, textAt(w.storeOf(box), 'a.txt')]).toEqual([content, 'one'])
    await store.store.put('late.txt', new Blob(['old']))
    d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
      const found = await backend.crawl!.list()
      await store.store.remove('late.txt')
      await d.addFile('late', 'late.txt', 'uploaded', [nas])
      return found
    } } }))
    await crawl.refresh(nas)
    expect(contentOf('late')).toMatchObject({ id: 'c-late', size: 8 })
  })
})

describe('a copy of a file of Drive', () => {
  test('is a file beside it, on the same stored bytes', async () => {
    const { d, contentOf, listed } = await setup()
    await d.library.commit(folder('f', 'Mine'))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND], 'f')
    await listed.duplicate('f1')
    await listed.duplicate('f1')
    const files = [...d.library.view().nodes.values()].filter(isFile)
    expect(files.map(({ name, parentId, modifiedAt }) => `${parentId} ${name} ${modifiedAt}`).sort()).toEqual(['f a (copy 2).txt 1', 'f a (copy).txt 1', 'f a.txt 1'])
    expect(new Set(files.map(({ id }) => contentOf(id)!.id))).toEqual(new Set(['c-f1']))
    await expect(listed.duplicate('f')).rejects.toThrow('This file is gone.')
  })

  test('has bytes of its own where a person can change those of the first', async () => {
    const { d, nas, store, crawl, listed, at, contentOf, pathOfNode, listing } = await setup()
    const [id] = await listed.take([at('trip/b.txt')], { starred: true })
    await listed.duplicate(id!)
    const copy = [...d.library.view().nodes.values()].filter(isFile).find(node => node.id !== id)!
    expect([pathOfNode(copy.id), contentOf(copy.id)!.omitted]).toEqual(['trip/b (copy).txt', contentOf(id)!.omitted])
    expect(contentOf(copy.id)).toMatchObject({ size: 3, replicas: [{ backendId: nas, locator: 'trip/b (copy).txt' }] })
    await store.store.put('trip/b.txt', new Blob(['two, and more']))
    await crawl.refresh(nas)
    expect([await d.read('b.txt'), await d.read('b (copy).txt')]).toEqual(['two, and more', 'two'])
    expect(listing()).toEqual(['a.txt', 'trip/day 1/c.txt', 'trips/d.txt'])
  })
})
