// A copy of a file that another app saves again while it is copied.
import { expect, test } from 'vite-plus/test'

import { folder } from '../library/helpers'
import { dav, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

test('a file that grew between the look at it and the read is not copied up to its old size', async () => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  await d.library.commit(folder('f', 'Mine'))
  const store = w.storeOf(nas)
  await store.store.put('letter.txt', new Blob(['Dear Ada']))
  const { crawl, listed } = listedOn(w, d)
  await listed.move([{ backendId: nas, path: 'letter.txt', folder: false }], { path: 'Mine', id: 'f' })

  const { read } = store.store
  let reads = 0
  store.store.read = (path, start, end, signal) => {
    if (++reads === 1) store.objects.set(path, { bytes: new TextEncoder().encode('My dear Ada, how are you?'), modified: 1 })
    return read(path, start, end, signal)
  }
  for (let round = 0; round < 4; round++) {
    await w.server.advance(10 * 60_000)
    await d.pass()
    await crawl.refresh(nas)
    await d.library.commit([])
  }
  // Drive has the one or the other, but nothing between them.
  expect(['Dear Ada', 'My dear Ada, how are you?']).toContain(await d.read('letter.txt').catch(() => 'does not open'))
})
