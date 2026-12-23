// What a scan found is a while old when it ends, and Drive has gone on meanwhile.
import type { CrawledObject } from '../../src/backends/port'
import type { Platform } from '../../src/platform/port'

import { describe, expect, test } from 'vite-plus/test'

import { listedFiles } from '../../src/domain/crawl'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { pass } from '../../src/transfer/policy'
import { purge } from '../../src/transfer/purge'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld, textAt } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  await d.storage.setPrimary(nas)
  const { crawl } = listedOn(w, d)
  /** Scans the storage, and does `meanwhile` once that has read what lies there. */
  const scan = async (meanwhile: () => Promise<unknown>, seen = (found: CrawledObject[]) => found) => {
    d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
      const found = seen(await backend.crawl!.list())
      await meanwhile()
      return found
    } } }))
    await crawl.refresh(nas)
    await d.library.commit([])
  }
  const contentOf = (id: string) => {
    const node = d.library.view().nodes.get(id)
    return node && isFile(node) ? d.library.view().contents.get(node.contentId) : undefined
  }
  return { d, nas, store: w.storeOf(nas), scan, contentOf }
}

test('a file that got the name of a deleted one during a scan is not taken for that one', async () => {
  const { d, nas, store, scan, contentOf } = await setup()
  await d.addFile('old', 'report.pdf', 'the old report, a long one', [nas])
  await d.addFile('new', 'report 2.pdf', 'the new one', [nas])
  await scan(async () => {
    await purge(d.parts, ['old'])
    await d.pass()
    await d.library.commit([{ e: 'file', id: 'new', g: 'name', v: 'report.pdf' }])
    await d.pass()
    await d.pass()
  })
  expect(textAt(store, 'report.pdf')).toBe('the new one')
  expect(contentOf('new')).toMatchObject({ id: 'c-new', size: 11 })
  expect(await d.read('report.pdf').catch(() => null)).toBe('the new one')
})

test('one that was half written when a scan saw it is not cut to that', async () => {
  const { d, nas, store, scan, contentOf } = await setup()
  await d.addFile('f1', 'film.mp4', 'a long film', [FKN_BACKEND])
  await d.library.commit([pass('c-f1', FKN_BACKEND, true)])
  // Drive copies what an app saved to the storage of the settings, which shows a file while it is written.
  await scan(async () => {
    await d.pass()
    await d.pass()
  }, found => [...found, { path: 'film.mp4', size: 6, modified: 1 }])
  expect(textAt(store, 'film.mp4')).toBe('a long film')
  expect(contentOf('f1')).toMatchObject({ id: 'c-f1', size: 11, replicas: [{ backendId: nas }] })
  expect(await d.read('film.mp4')).toBe('a long film')
})

// A scan of a large storage takes minutes, and one begins with every page that is opened.
test.for<[string, (before: CrawledObject[], after: CrawledObject[]) => CrawledObject[]]>([
  ['before the move', before => before],
  ['after the move', (_, after) => after],
  ['in neither place', (before, after) => [...before.filter(each => !each.path.startsWith('trip/')), ...after.filter(each => each.path.startsWith('trip/'))]],
  ['in both places', (before, after) => [...before, ...after]],
  ['partly in each', (before, after) => [...before.filter(each => !each.path.endsWith('d.txt')), ...after.filter(each => each.path.endsWith('d.txt'))]],
])('a folder and a file that are moved stay listed when a scan reads the storage %s', async ([, read]) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const { store } = w.storeOf(nas)
  for (const at of ['trip/a.txt', 'trip/days/b.txt', 'trip/days/d.txt', 'years/2024/c.txt']) await store.put(at, new Blob([at]))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
    const before = await backend.crawl!.list()
    await listed.move([{ backendId: nas, path: 'trip/a.txt', folder: false }, { backendId: nas, path: 'trip/days', folder: true }], { path: 'years' })
    return read(before, await backend.crawl!.list())
  } } }))
  await crawl.refresh(nas)
  const paths = ['years/2024/c.txt', 'years/a.txt', 'years/days/b.txt', 'years/days/d.txt']
  expect(pathsOf(w.storeOf(nas))).toEqual(paths)
  expect(listedFiles(d.library.view(), crawl.view()).get(nas)!.map(file => file.path).sort()).toEqual(paths)
})

test('a file that only the scan has seen goes along with its folder', async () => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const { store } = w.storeOf(nas)
  await store.put('trip/a.txt', new Blob(['a']))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  await store.put('trip/new.txt', new Blob(['new']))
  d.wraps.set(nas, backend => ({ ...backend, crawl: {
    ...backend.crawl!,
    list: async () => {
      const found = await backend.crawl!.list()
      await listed.rename([{ backendId: nas, path: 'trip', folder: true }], 'tour')
      return found
    },
    moveFolder: async (from, to) => {
      for (const name of ['a.txt', 'new.txt']) await store.move(`${from}/${name}`, `${to}/${name}`, name.length - 4)
    },
  } }))
  await crawl.refresh(nas)
  expect(pathsOf(w.storeOf(nas))).toEqual(['tour/a.txt', 'tour/new.txt'])
  expect(listedFiles(d.library.view(), crawl.view()).get(nas)!.map(file => file.path).sort()).toEqual(['tour/a.txt', 'tour/new.txt'])
})

// Two tabs that a browser opens again both scan the storage at once, and so do two devices.
describe('a file whose change two devices see', () => {
  const EDITED = 'Dear Ada, how are you?'

  const setupEdited = async () => {
    const w = storageWorld()
    /** What the second device is answered when it asks what the others did, unless it is asked now. */
    let heard: Awaited<ReturnType<Platform['files']['list']>> | null = null
    const [d, other] = [await w.device(), await w.device({ files: files => ({ ...files, list: async () => heard ?? files.list() }) })]
    const nas = await d.storage.add(dav('Nas', false))
    await d.library.commit(folder('f', 'Mine'))
    await other.library.sync()
    const store = w.storeOf(nas)
    await store.store.put('letter.txt', new Blob(['Dear Ada']))
    const [here, there] = [listedOn(w, d), listedOn(w, other)]
    const [id] = await here.listed.take([{ backendId: nas, path: 'letter.txt', folder: false }], { starred: true })
    await other.library.sync()
    await store.store.put('letter.txt', new Blob([EDITED]))
    const moved = async () => {
      await d.library.commit([{ e: 'file', id: id!, g: 'parent', v: 'f' }])
      for (let round = 0; round < 3; round++) {
        await w.server.advance(60 * 60_000)
        await d.pass()
      }
    }
    const isDeaf = async (deaf: boolean) => {
      heard = deaf ? await other.platform.files.list() : null
    }
    return { w, d, other, nas, store, here, there, id: id!, moved, isDeaf }
  }

  test('leaves nothing behind when it is moved in Drive', async () => {
    const { d, other, nas, store, here, there, moved } = await setupEdited()
    await Promise.all([here.crawl.refresh(nas), there.crawl.refresh(nas)])
    await other.library.commit([])
    await d.library.sync()
    await moved()
    expect(await d.read('letter.txt')).toBe(EDITED)
    expect(pathsOf(store)).toEqual(['Mine/letter.txt'])
  })

  test('opens from a copy that the first made before the word of the second arrived', async () => {
    const { w, d, other, nas, here, there, id, isDeaf } = await setupEdited()
    const box = await d.storage.add(dav('Box', true))
    await other.library.sync()
    await isDeaf(true)
    await here.crawl.refresh(nas)
    await here.providers.set(id, box, true)
    await w.server.advance(1_000)
    await there.crawl.refresh(nas)
    await isDeaf(false)
    await other.library.commit([])
    await d.library.sync()
    await here.providers.set(id, nas, false)
    expect(await d.read('letter.txt')).toBe(EDITED)
  })

  test('is not put back where it was by a second scan that ends after the first device moved it', async () => {
    const { d, other, nas, store, here, there, moved } = await setupEdited()
    other.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
      const found = await backend.crawl!.list()
      await here.crawl.refresh(nas)
      await moved()
      return found
    } } }))
    await there.crawl.refresh(nas)
    await other.library.commit([])
    await d.library.sync()
    expect(await d.read('letter.txt')).toBe(EDITED)
    expect(pathsOf(store)).toEqual(['Mine/letter.txt'])
  })
})
