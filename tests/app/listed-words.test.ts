// What a person reads when something they did to files on a storage was not done.
import { expect, test } from 'vite-plus/test'

import { platformError } from '../../src/platform/port'
import { messageOf } from '../../src/ui/shared/message'
import { folder } from '../library/helpers'
import { dav, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

test('a storage that is signed out is not something to try again', async () => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  await w.storeOf(nas).store.put('a.txt', new Blob(['a']))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, move: () => Promise.reject(platformError('denied', 'Sign in to this storage again.')) } }))
  const refused = await listed.rename([{ backendId: nas, path: 'a.txt', folder: false }], 'b.txt').catch((error: unknown) => error)
  expect(messageOf(refused)).not.toBe('That did not work. Try again.')
})

test('a folder that is gone is not one that was moved into Drive', async () => {
  const w = storageWorld()
  const d = await w.device()
  await d.library.commit(folder('f', 'Mine'))
  const nas = await d.storage.add(dav('Nas', false))
  const { store } = w.storeOf(nas)
  await store.put('trip/a.txt', new Blob(['a']))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  await store.move('trip/a.txt', 'tour/a.txt', 1)
  await expect(listed.move([{ backendId: nas, path: 'trip', folder: true }], { path: 'Mine', id: 'f' })).rejects.toThrow('"trip" has changed or is gone.')
})
