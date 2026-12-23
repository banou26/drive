// The original of a file that was moved into Drive goes once the storages of the settings have it. The library says that
// they do, and what lies there can be another file by then.
import { expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { replicate } from '../../src/transfer/reconcile'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld, textAt } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const setup = async (files: Record<string, string>) => {
  const w = storageWorld()
  const [d, other] = [await w.device(), await w.device()]
  const [box, nas] = [await d.storage.add(dav('Box', false)), await d.storage.add(dav('Nas', false))]
  await d.storage.setPrimary(nas)
  await d.library.commit(folder('f', 'Mine'))
  const [from, to] = [w.storeOf(box), w.storeOf(nas)]
  for (const [path, text] of Object.entries(files)) await from.store.put(path, new Blob([text]))
  await listedOn(w, d).listed.move([{ backendId: box, path: 'scans', folder: true }], { path: 'Mine', id: 'f' })
  await other.library.sync()
  const left = async () => {
    for (const each of [d, other]) await each.library.sync()
    for (let round = 0; round < 3; round++) {
      await w.server.advance(10 * 60_000)
      await d.pass()
    }
    return [from, to].flatMap(store => pathsOf(store).map(path => textAt(store, path) ?? '')).sort()
  }
  return { d, other, nas, to, left }
}

test('an original stays when another device wrote a file over its copy whose name differs in case alone', async () => {
  const { d, other, nas, to, left } = await setup({ 'scans/page.pdf': 'page 1', 'scans/Page.pdf': 'the second page' })
  // OneDrive and the disks of macOS and Windows take both names for one, and most servers the later file for a newer version.
  const { put } = to.store
  let arrive = () => {}
  const both = new Promise<void>(resolve => {
    arrive = resolve
  })
  let writers = 0
  to.store.put = async (path, data, options) => {
    if (++writers === 2) arrive()
    await both
    await put(path.toLowerCase(), data, { ...options, createOnly: false })
  }
  const { size, remove } = to.store
  to.store.size = path => size(path.toLowerCase())
  to.store.remove = path => remove(path.toLowerCase())
  const [one, two] = [...d.library.view().contents.values()]
  await Promise.all([replicate(d.parts, one!, nas), replicate(other.parts, two!, nas)])
  expect(await left()).toEqual(expect.arrayContaining(['page 1', 'the second page']))
})

test('an original stays when its copy was taken away before it went', async () => {
  const { d, nas, to, left } = await setup({ 'scans/page.pdf': 'page 1' })
  const [content] = [...d.library.view().contents.values()]
  await replicate(d.parts, content!, nas)
  await to.store.remove(pathsOf(to)[0]!)
  expect(await left()).toEqual(['page 1'])
})

test('an original stays while the storage of its copy cannot be reached', async () => {
  const { d, nas, to, left } = await setup({ 'scans/page.pdf': 'page 1' })
  const [content] = [...d.library.view().contents.values()]
  await replicate(d.parts, content!, nas)
  to.state.fail = 'unavailable'
  expect(await left()).toEqual(['page 1', 'page 1'])
  to.state.fail = null
  expect(await left()).toEqual(['page 1'])
})

test('nothing of this holds up a move to FKN storage', async () => {
  const { d, left } = await setup({ 'scans/page.pdf': 'page 1' })
  await d.storage.setPrimary(FKN_BACKEND)
  expect(await left()).toEqual([])
  expect(await d.read('page.pdf')).toBe('page 1')
})
