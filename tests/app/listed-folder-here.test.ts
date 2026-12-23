// A folder on this device is another one on each computer that has the storage, with files of its own.
import type { BackendConfig } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { replicate } from '../../src/transfer/reconcile'
import { createMemoryStore } from '../fake/raw'
import { folder } from '../library/helpers'
import { pathsOf, storageWorld, textAt } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const DISK: BackendConfig = { kind: 'local', name: 'Pictures', encrypted: false, mirror: false }

/** Two computers that have the storage. In the folder of each lies another file of the name `name`. */
const setup = async (name: string, ...texts: [string, string]) => {
  const w = storageWorld()
  const [laptop, desktop] = [await w.device(), await w.device()]
  const disk = await laptop.storage.add(DISK)
  await laptop.library.commit(folder('f', 'Mine'))
  await desktop.library.sync()
  const disks = new Map<typeof laptop, ReturnType<typeof createMemoryStore>>()
  for (const [at, d] of [laptop, desktop].entries()) {
    const own = createMemoryStore()
    await own.store.put(name, new Blob([texts[at]!]))
    disks.set(d, own)
    d.wraps.set(disk, () => createExternalBackend(d.library.view().backends.get(disk)!, own.store))
  }
  const [here, there] = [laptop, desktop].map(d => listedOn(w, d, async () => 'ready'))
  return { laptop, desktop, disk, disks, here: here!, there: there! }
}

test.for([
  ['makes the copy', true],
  ['does all of the work', false],
] as const)('a file moved into Drive from a folder on one computer is not one of the same name and size on another that %s', async ([, isClosed]) => {
  // Photos that a camera does not compress all have one size, and it begins again with the same names.
  const { laptop, desktop, disk, disks, here } = await setup('DSC00001.ARW', 'the wedding', 'a test shot')
  await here.listed.move([{ backendId: disk, path: 'DSC00001.ARW', folder: false }], { path: 'Mine', id: 'f' })
  await desktop.library.sync()
  const file = [...desktop.library.view().nodes.values()].find(isFile)!
  if (isClosed) await replicate(desktop.parts, desktop.library.view().contents.get(file.contentId)!, FKN_BACKEND).catch(() => {})
  else await desktop.pass()
  await laptop.library.sync()
  await laptop.pass()
  await laptop.pass()

  const opened = await laptop.read(file.name).catch(() => null)
  expect({
    opened, onLaptop: textAt(disks.get(laptop)!, 'DSC00001.ARW'), onDesktop: textAt(disks.get(desktop)!, 'DSC00001.ARW'),
  }).toEqual({ opened: 'the wedding', onLaptop: null, onDesktop: 'a test shot' })
})

test('a file with a star that a person goes on writing opens as it is now, and never as that of another computer', async () => {
  const { laptop, desktop, disk, disks, here, there } = await setup('letter.txt', 'Dear', 'a letter to someone else')
  const [id] = await here.listed.take([{ backendId: disk, path: 'letter.txt', folder: false }], { starred: true })
  await desktop.library.sync()
  await there.crawl.refresh(disk)
  await laptop.library.sync()
  expect(await laptop.read('letter.txt')).toBe('Dear')

  for (const text of ['Dear Ada', 'Dear Ada, how are you?']) {
    await disks.get(laptop)!.store.put('letter.txt', new Blob([text]))
    await here.crawl.refresh(disk)
    await laptop.library.commit([])
    expect(await laptop.read('letter.txt')).toBe(text)
    await desktop.library.sync()
    await there.crawl.refresh(disk)
    await desktop.library.commit([])
    await laptop.library.sync()
    expect(await laptop.read('letter.txt')).toBe(text)
  }
  expect(laptop.library.view().nodes.get(id!)?.starred).toBe(true)
})

test('nor is a copy made of that one', async () => {
  const { desktop, disk, disks, here, there } = await setup('DSC00001.ARW', 'the wedding', 'a test shot')
  const [id] = await here.listed.take([{ backendId: disk, path: 'DSC00001.ARW', folder: false }], { starred: true })
  await desktop.library.sync()
  await expect(there.listed.duplicate(id!)).rejects.toMatchObject({ code: 'not-found' })
  expect(pathsOf(disks.get(desktop)!)).toEqual(['DSC00001.ARW'])
  await here.listed.duplicate(id!)
  desktop.wraps.set(disk, backend => ({ ...backend, move: undefined }))
  await expect(there.listed.duplicate(id!)).rejects.toThrow('This storage is not available here.')
})
