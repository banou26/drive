// "Make a copy" keeps what a file is now, whatever becomes of the first.
import type { BackendConfig } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { isFile } from '../../src/domain/types'
import { createMemoryStore } from '../fake/raw'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

test.for<[string, BackendConfig]>([
  ['not encrypted', dav('Nas', false)],
  ['encrypted', dav('Nas', true)],
])('a copy of a file that a person can change on its storage stays as it was made: %s', async ([, config]) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(config)
  const { store } = createMemoryStore()
  d.wraps.set(nas, () => createExternalBackend(d.library.view().backends.get(nas)!, store))
  await store.put('letter.txt', new Blob(['Dear Ada']))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  const [id] = await listed.take([{ backendId: nas, path: 'letter.txt', folder: false }], { starred: true })
  await listed.duplicate(id!)
  const copy = [...d.library.view().nodes.values()].filter(isFile).find(node => node.id !== id)!
  expect(await d.read(copy.name)).toBe('Dear Ada')

  await store.put('letter.txt', new Blob(['Dear Ada, how are you?']))
  await crawl.refresh(nas)
  await d.library.commit([])
  expect(await d.read('letter.txt')).toBe('Dear Ada, how are you?')
  expect(await d.read(copy.name)).toBe('Dear Ada')
})

test.for<[string, { encrypted: boolean, isDefault: boolean }]>([
  ['the default storage, not encrypted', { encrypted: false, isDefault: true }],
  ['the default storage, encrypted', { encrypted: true, isDefault: true }],
  ['a storage that is made the default after that, encrypted', { encrypted: true, isDefault: false }],
])('a copy of a file on its way into Drive opens, and lies where it belongs: on %s', async ([, { encrypted, isDefault }]) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', encrypted))
  if (isDefault) await d.storage.setPrimary(nas)
  await d.library.commit(folder('f', 'Mine'))
  await w.storeOf(nas).store.put('letter.txt', new Blob(['Dear Ada']))
  const { listed } = listedOn(w, d)
  await listed.move([{ backendId: nas, path: 'letter.txt', folder: false }], { path: 'Mine', id: 'f' })
  const [first] = [...d.library.view().nodes.values()].filter(isFile)
  await listed.duplicate(first!.id)
  await d.storage.setPrimary(nas)
  for (let round = 0; round < 3; round++) {
    await w.server.advance(10 * 60_000)
    await d.pass()
  }
  expect([await d.read('letter.txt'), await d.read('letter (copy).txt')]).toEqual(['Dear Ada', 'Dear Ada'])
  const paths = pathsOf(w.storeOf(nas))
  expect(encrypted ? paths.map(path => path.split('/')[0]) : paths).toEqual(encrypted ? ['objects', 'objects'] : ['Mine/letter (copy).txt', 'Mine/letter.txt'])
})
