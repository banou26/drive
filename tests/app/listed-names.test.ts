// Storage that ignores case (OneDrive, the disks of macOS and Windows) or stores names in another Unicode form (Nextcloud)
// answers a listing in its own spelling. A copy that Drive made there is still Drive's, and not a file of the person's.
import type { RawStore } from '../../src/backends/raw'

import { expect, test } from 'vite-plus/test'

import { moveByCopy } from '../../src/backends/raw/move'
import { listedFiles } from '../../src/domain/crawl'
import { folded } from '../../src/domain/name'
import { FKN_BACKEND } from '../../src/domain/types'
import { folder } from '../library/helpers'
import { dav, pathsOf, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

/** Makes `store` keep the spelling of the folders and files it has: `spelled` tells the names it takes for one. */
const asDisk = (store: RawStore, objects: ReadonlyMap<string, unknown>, spelled: (name: string) => string, stored = (name: string) => name) => {
  const { put, read, size, remove, copy } = store
  const at = (path: string) => path.split('/').reduce((folder, name) => {
    const under = [...objects.keys()].filter(each => folder === '' || each.startsWith(`${folder}/`)).map(each => each.slice(folder === '' ? 0 : folder.length + 1).split('/')[0]!)
    return `${folder === '' ? '' : `${folder}/`}${under.find(each => spelled(each) === spelled(name)) ?? stored(name)}`
  }, '')
  const own = {
    put: (path, ...rest) => put(at(path), ...rest),
    read: (path, ...rest) => read(at(path), ...rest),
    size: path => size(at(path)),
    remove: path => remove(at(path)),
    copy: (from, to, options) => copy(at(from), at(to), options),
  } satisfies Partial<RawStore>
  Object.assign(store, own, { move: moveByCopy(own) })
}

test.for<[string, string, string, (name: string) => string, ((name: string) => string)?]>([
  ['ignores case', 'docs', 'Docs/plan.txt', folded],
  ['stores names in another Unicode form', 'own', 'Café/plan.txt'.normalize('NFD'), name => name.normalize('NFC'), name => name.normalize('NFC')],
])('a copy that Drive has on storage that %s is not listed as a file of the person', async ([, own, path, spelled, stored]) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const { store, objects } = w.storeOf(nas)
  await store.put(`${own}/letter.txt`, new Blob(['Dear Ada']))
  asDisk(store, objects, spelled, stored)

  const [at = '', name = ''] = path.split('/')
  await d.library.commit(folder('f', at))
  await d.addFile('f1', name, 'the only copy', [nas], 'f')
  expect(await d.read(name)).toBe('the only copy')
  expect(d.library.view().contents.get('c-f1')!.replicas.map(({ backendId }) => backendId)).not.toContain(FKN_BACKEND)

  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  const shown = listedFiles(d.library.view(), crawl.view()).get(nas)!.map(file => file.path)
  // Beside the file of Drive there is a second one of the same name, which looks like a copy that is too much.
  for (const each of shown.filter(each => each.endsWith(name))) await listed.remove([{ backendId: nas, path: each, folder: false }])
  expect(pathsOf(w.storeOf(nas))).toHaveLength(2)
  expect(await d.read(name).catch(() => null)).toBe('the only copy')
  expect(shown).toEqual([`${own}/letter.txt`])
})

test.for<[string, string[], string[]]>([
  ['another one', ['tour/1.jpg', 'tour/2.jpg'], []],
  ['one of Drive', [], ['tour/1.jpg']],
])('a folder that gets the name of %s does not become one with it, since nothing takes them apart again', async ([, theirs, own]) => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const { store } = w.storeOf(nas)
  const files = [...own, ...theirs, 'trip/3.jpg', 'trip/4.jpg']
  for (const path of [...theirs, 'trip/3.jpg', 'trip/4.jpg']) await store.put(path, new Blob([path]))
  if (own.length > 0) {
    await d.library.commit(folder('f', 'tour'))
    await d.addFile('f1', '1.jpg', 'a photo', [nas], 'f')
  }
  // S3 and a folder on this device move no folder by themselves.
  d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, moveFolder: undefined } }))
  const { crawl, listed } = listedOn(w, d)
  await crawl.refresh(nas)
  await expect(listed.rename([{ backendId: nas, path: 'trip', folder: true }], 'tour')).rejects.toThrow('"tour" is already there.')
  expect(pathsOf(w.storeOf(nas))).toEqual(files)
})
