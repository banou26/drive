// A link names one stored copy, so it goes on opening what its file was when the link was made, also once the file has
// changed in a folder that is kept like Drive. That copy stays for the link alone, and has to go with it.
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { hashFile } from '../../src/crypto/sha256'
import { linkedOf } from '../../src/domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { bring } from '../../src/transfer/folder-bring'
import { newFile } from '../../src/transfer/plan'
import { purge } from '../../src/transfer/purge'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT } from '../library/helpers'
import { fakeMedia } from '../media/fake'
import { manifestOf, pairOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, pathsOf, storageWorld } from './storage-rig'

const fileOf = (d: Device, id: string) => {
  const node = d.library.view().nodes.get(id)
  if (!node || !isFile(node)) throw new Error(`${id} is no file`)
  return node
}

/** What a computer does when the bytes of a file change in its folder. */
const change = async (d: Device, id: string, text: string) => {
  const { contentId, name } = fileOf(d, id)
  const file = new File([text], name, { lastModified: 5 })
  const seen = { size: text.length, modified: 5 }
  const row = { path: name, node: id, content: contentId, size: 0, modified: 1 }
  const media = fakeMedia()
  const options = { parts: d.parts, media, now: () => 9, newId: () => crypto.randomUUID(), deviceZone: () => 0, room: () => {}, isHere: () => false }
  if (!await bring(options, { do: 'replace', row, seen }, file, await hashFile(file))) throw new Error('nothing was brought')
}

/** Trip with `a` and `b`, on FKN and on added storage, and the link of `a`. */
const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  const box = await d.storage.add(dav('Box', true, true))
  await tripTree(d, [FKN_BACKEND, box])
  const parts = shareParts(w, d)
  await shareFile(parts, 'a')
  const [locator, key] = pairOf(d, 'c-a')!
  const objects = () => w.server.objectUrls(ACCOUNT)
  return { w, d, parts, box, locator, opened: () => textAnonymously(w, locator, key), objects }
}

describe('a file that has a link and changes', () => {
  test('has its new version, while the link opens the old one, of which only that copy stays', async () => {
    const { d, box, opened, locator } = await setup()
    await change(d, 'a', 'changed')
    await d.pass()
    expect(await d.read('a.txt')).toBe('changed')
    expect(await opened()).toBe('aaa')
    expect(d.library.view().contents.get('c-a')?.replicas.map(each => [each.backendId, each.locator])).toEqual([[FKN_BACKEND, locator]])
    expect(d.library.view().contents.get(fileOf(d, 'a').contentId)?.replicas.map(each => each.backendId).sort()).toEqual([box, FKN_BACKEND].sort())
  })

  test('changes again, and the link still opens what it did', async () => {
    const { d, opened } = await setup()
    await change(d, 'a', 'changed')
    await change(d, 'a', 'changed again')
    await d.pass()
    expect(await d.read('a.txt')).toBe('changed again')
    expect(await opened()).toBe('aaa')
  })

  test('takes the old version off FKN with its link, and stores nothing again', async () => {
    const { d, parts, opened, objects, locator } = await setup()
    await change(d, 'a', 'changed')
    await d.pass()
    const before = objects()
    await stopSharing(parts, 'a')
    expect(await opened()).toBeNull()
    expect(objects()).toEqual(before.filter(each => each !== locator))
    expect(d.library.view().contents.has('c-a')).toBe(false)
    expect([fileOf(d, 'a').sharedAt, await d.read('a.txt')]).toEqual([null, 'changed'])
  })

  test('takes it off when its link ends before the copies elsewhere are gone, and those follow', async () => {
    const { w, d, parts, box, opened } = await setup()
    await change(d, 'a', 'changed')
    await stopSharing(parts, 'a')
    expect(await opened()).toBeNull()
    await d.pass()
    expect(d.library.view().contents.has('c-a')).toBe(false)
    expect(pathsOf(w.storeOf(box))).toHaveLength(2)
  })

  test('is shared anew as it is now', async () => {
    const { w, d, parts } = await setup()
    await change(d, 'a', 'changed')
    await stopSharing(parts, 'a')
    await shareFile(parts, 'a')
    expect(await textAnonymously(w, ...pairOf(d, linkedOf(fileOf(d, 'a')))!)).toBe('changed')
  })

  test('takes the old version with it when it is deleted for good', async () => {
    const { d, opened, objects } = await setup()
    await change(d, 'a', 'changed')
    await d.pass()
    await purge(d.parts, ['a', 'b'])
    await d.pass()
    expect(await opened()).toBeNull()
    expect(objects()).toEqual([])
  })

  test('leaves the old version to a file that has it too, out of reach of the link once the first is deleted', async () => {
    const { d, parts, opened } = await setup()
    await d.library.commit(newFile({ id: 'twin', contentId: 'c-a', name: 'twin.txt', parentId: null, modifiedAt: 1, addedAt: 1 }))
    await change(d, 'a', 'changed')
    await d.pass()
    expect(await opened()).toBe('aaa')
    await purge(d.parts, ['a'])
    for (const share of d.library.view().shares.values()) await endShare(parts, share.id)
    await d.pass()
    expect(await opened()).toBeNull()
    expect(await d.read('twin.txt')).toBe('aaa')
  })
})

test('the link of a folder goes on with the versions that it listed, each until it ends', async () => {
  const { w, d, parts, opened, objects } = await setup()
  const id = await createShare(parts, { kind: 'folder', target: 'top' })
  const listed = async () => {
    const files = (await manifestOf(w, d.library.view().shares.get(id)!))?.files ?? []
    return Promise.all(files.map(async file => [file.name, await textAnonymously(w, file.locator, file.key)]))
  }
  await change(d, 'a', 'changed')
  await change(d, 'b', 'changed too')
  await d.pass()
  expect(await listed()).toEqual([['a.txt', 'aaa'], ['b.txt', 'bbb']])
  await stopSharing(parts, 'a')
  await d.pass()
  expect(await listed()).toEqual([['a.txt', 'aaa'], ['b.txt', 'bbb']])
  await endShare(parts, id)
  await d.pass()
  expect(await opened()).toBeNull()
  expect(objects()).toHaveLength(2)
  expect([await d.read('a.txt'), await d.read('b.txt')]).toEqual(['changed', 'changed too'])
})
