// A pack is stored like any content: mirrored where contents are, readable when a copy is lost, and gone once no photo uses it.
import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { createPackReader } from '../../src/transfer/packs'
import { purge } from '../../src/transfer/purge'
import { ACCOUNT } from '../library/helpers'
import { png } from '../media/bytes'
import { addPhoto, manualPacks } from './photo-rig'
import { dav, pathsOf, replicaOn, storageWorld } from './storage-rig'

const IMAGE = { kind: 'image', takenAt: 5, width: 1, height: 1 } as const

const packed = async () => {
  const w = storageWorld()
  const d = await w.device()
  const one = await addPhoto(d, 'f1', png(1, 1), { media: IMAGE })
  const two = await addPhoto(d, 'f2', png(2, 2), { media: IMAGE })
  const packs = manualPacks(d)
  packs.add(one, new Uint8Array([1, 1]), '#000000')
  packs.add(two, new Uint8Array([2, 2, 2]), '#000000')
  await packs.flush()
  const grid = (id: string) => d.library.view().contents.get(id)!.thumbs!.grid
  return { w, d, one, two, grid }
}

describe('packs on storage', () => {
  test('a mirror gets a copy of the pack, and a picture still reads once the FKN copy is gone', async () => {
    const { w, d, one, grid } = await packed()
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.pass()
    expect(replicaOn(d.library, 'pack1', mirror)).toBeDefined()
    expect(d.reconciler().view().backends.get(mirror)).toMatchObject({ wanted: 2, present: 2 })
    const fkn = replicaOn(d.library, 'pack1', FKN_BACKEND)!
    await d.fkn.remove(fkn)
    expect(w.server.objectUrls(ACCOUNT)).not.toContain(fkn.locator)
    expect(await createPackReader({ parts: d.parts, health: d.health }).read(grid(one))).toEqual(new Uint8Array([1, 1]))
    expect(pathsOf(w.storeOf(mirror))).toHaveLength(3)
  })

  test('a readable mirror keeps the pack under .drive/thumbs/', async () => {
    const { w, d } = await packed()
    const mirror = await d.storage.add(dav('Disk', false, true))
    await d.pass()
    expect(pathsOf(w.storeOf(mirror))).toEqual(['.drive/thumbs/pack1', 'f1.png', 'f2.png'])
  })

  test('a pack whose photos are all trashed is not copied anew', async () => {
    const { w, d } = await packed()
    await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 1 }, { e: 'file', id: 'f2', g: 'trash', v: 1 }])
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.pass()
    expect(pathsOf(w.storeOf(mirror))).toEqual([])
  })

  test('purging one of two photos keeps the pack, purging the last kills it and removes its copies', async () => {
    const { w, d, two, grid } = await packed()
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await d.pass()
    const copies = [replicaOn(d.library, 'pack1', FKN_BACKEND)!.locator, replicaOn(d.library, 'pack1', mirror)!.locator]
    await purge(d.parts, ['f1'])
    expect(d.library.view().contents.has('pack1')).toBe(true)
    expect(w.server.objectUrls(ACCOUNT)).toContain(copies[0])
    expect(await createPackReader({ parts: d.parts }).read(grid(two))).toEqual(new Uint8Array([2, 2, 2]))
    await purge(d.parts, ['f2'])
    expect(d.library.view().contents.has('pack1')).toBe(false)
    expect(w.server.objectUrls(ACCOUNT)).not.toContain(copies[0])
    expect(pathsOf(w.storeOf(mirror))).not.toContain(copies[1])
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(pathsOf(w.storeOf(mirror))).toEqual([])
  })

  test('a pack used only by a trashed photo stays until that photo is purged', async () => {
    const { d } = await packed()
    await d.library.commit([{ e: 'file', id: 'f2', g: 'trash', v: 1 }])
    await purge(d.parts, ['f1'])
    expect(d.library.view().contents.has('pack1')).toBe(true)
  })

  test('purging a file of a content another file shares keeps the content and the pack', async () => {
    const { d, one } = await packed()
    await d.library.commit([
      { e: 'file', id: 'f3', g: 'born', v: 1 },
      { e: 'file', id: 'f3', g: 'name', v: 'copy.png' },
      { e: 'file', id: 'f3', g: 'parent', v: null },
      { e: 'file', id: 'f3', g: 'body', v: { contentId: one, modifiedAt: 1 } },
    ])
    await purge(d.parts, ['f1', 'f2'])
    expect(d.library.view().contents.has(one)).toBe(true)
    expect(d.library.view().contents.has('pack1')).toBe(true)
  })
})
