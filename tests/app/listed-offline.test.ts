// A device that cannot ask what the others did has a list that may be hours old.
import type { Listed } from '../../src/app/listed'

import { expect, test } from 'vite-plus/test'

import { platformError } from '../../src/platform/port'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const setup = async () => {
  const w = storageWorld()
  let isAway = false
  const [d, other] = [await w.device({ files: files => ({
    ...files, list: () => (isAway ? Promise.reject(platformError('unavailable', 'offline')) : files.list()),
  }) }), await w.device()]
  const nas = await d.storage.add(dav('Nas', false))
  await other.library.sync()
  const store = w.storeOf(nas)
  for (const path of ['a.txt', 'trip/c.txt']) await store.store.put(path, new Blob([path]))
  const [here, there] = [listedOn(w, d), listedOn(w, other)]
  await here.crawl.refresh(nas)
  const item: Listed = { backendId: nas, path: 'a.txt', folder: false }
  const goAway = (away: boolean) => {
    isAway = away
  }
  return { w, d, other, nas, store, here, there, item, goAway }
}

test.for<[string, (listed: ReturnType<typeof listedOn>['listed'], item: Listed) => Promise<unknown>]>([
  ['renamed', (listed, item) => listed.rename([item], 'b.txt')],
  ['moved', (listed, item) => listed.move([item], { path: 'trip' })],
  ['deleted', (listed, item) => listed.remove([item])],
])('a file that another device made one of Drive is not %s while Drive cannot be asked', async ([, change]) => {
  const { w, other, store, here, there, item, goAway } = await setup()
  goAway(true)
  await there.listed.take([item], { starred: true })
  await w.server.advance(3 * 60 * 60_000)
  await change(here.listed, item).catch(() => {})
  expect(pathsOf(store)).toEqual(['a.txt', 'trip/c.txt'])
  expect(await other.read('a.txt').catch(() => null)).toBe('a.txt')
})

test('one whose change another device saw first, and that was moved since, is not put back by a scan without a connection', async () => {
  const { w, d, other, nas, store, here, there, item, goAway } = await setup()
  const [id] = await here.listed.take([item], { starred: true })
  await d.library.commit(folder('f', 'Mine'))
  await other.library.sync()
  goAway(true)
  await store.store.put('a.txt', new Blob(['a longer text']))
  const found = await d.backends().get(nas)!.crawl!.list()
  await there.crawl.refresh(nas)
  await other.library.commit([{ e: 'file', id: id!, g: 'parent', v: 'f' }])
  for (let round = 0; round < 3; round++) {
    await w.server.advance(60 * 60_000)
    await other.pass()
  }
  expect(pathsOf(store)).toEqual(['Mine/a.txt', 'trip/c.txt'])
  d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: () => Promise.resolve(found) } }))
  await here.crawl.refresh(nas)
  goAway(false)
  await d.library.sync()
  await d.library.commit([])
  await other.library.sync()
  expect(await other.read('a.txt').catch(() => null)).toBe('a longer text')
})
