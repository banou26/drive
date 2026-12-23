// Files of one name that a search shows from several folders, moved into one folder at once.
import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { createLocalStore } from '../../src/backends/raw/local'
import { directory } from '../fake/directory'
import { dav, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

test('files of one name that are moved into one folder at once are all kept', async () => {
  const w = storageWorld()
  const d = await w.device()
  const disk = await d.storage.add(dav('Disk', false))
  const handles = createMemoryLocalHandles()
  await handles.set(disk, directory({ 'march/invoice.pdf': 'of march', 'april/invoice.pdf': 'of april, longer', 'taxes/readme.txt': 'r' }))
  const store = createLocalStore(disk, handles)
  const writing = new Set<string>()
  d.wraps.set(disk, () => createExternalBackend(d.library.view().backends.get(disk)!, store, { writing }))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(disk)

  const items = ['march/invoice.pdf', 'april/invoice.pdf'].map(at => ({ backendId: disk, path: at, folder: false }))
  await listed.move(items, { path: 'taxes' }).catch(() => {})
  const texts = await Promise.all((await store.list('')).map(({ path: at, size }) => new Response(store.read(at, 0, size)).text()))
  expect(texts.sort()).toEqual(['of april, longer', 'of march', 'r'])
})
