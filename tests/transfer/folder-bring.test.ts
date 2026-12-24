// How a file of a folder comes into Drive. To store it can take an hour, and other computers and people go on meanwhile.
import type { Bringing } from '../../src/transfer/folder-bring'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { hashFile } from '../../src/crypto/sha256'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { bring } from '../../src/transfer/folder-bring'
import { newFile, newFolder } from '../../src/transfer/plan'
import { isLeaving } from '../../src/transfer/policy'
import { purge } from '../../src/transfer/purge'
import { ACCOUNT } from '../library/helpers'
import { fakeMedia } from '../media/fake'
import { dav, storageWorld } from './storage-rig'

const contentOf = (d: Device, id: string) => {
  const node = d.library.view().nodes.get(id)
  if (!node || !isFile(node)) throw new Error(`${id} is no file`)
  return node.contentId
}

const taking = (path: string, into: string | null = null) => (): Bringing => ({ do: 'take', path, into, seen: { size: 3, modified: 5 } })
const replacing = (id: string) => (d: Device): Bringing =>
  ({ do: 'replace', row: { path: `${id}.txt`, node: id, content: contentOf(d, id), size: 0, modified: 1 }, seen: { size: 3, modified: 5 } })

/** Does `step` with a file that holds `new`, with `meanwhile` between the moment its bytes are stored and the next one. */
const brings = async (d: Device, step: Bringing, meanwhile = async () => {}, newId = () => crypto.randomUUID() as string, isHere = (_: string) => false) => {
  const file = new File(['new'], 'a.txt', { lastModified: 5 })
  d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
    const stored = await backend.put(...args)
    await meanwhile()
    return stored
  } }))
  const options = { parts: d.parts, media: fakeMedia(), now: () => 9, newId, deviceZone: () => 0, room: () => {}, isHere }
  return bring(options, step, file, await hashFile(file)).finally(() => d.wraps.clear())
}

const setup = async () => {
  const w = storageWorld()
  const [d, elsewhere] = [await w.device(), await w.device()]
  await d.addFile('a', 'a.txt', 'one', [FKN_BACKEND])
  await d.library.commit(newFolder('trip', 'trip', null, 1))
  await elsewhere.library.sync()
  return { w, d, elsewhere, objects: () => w.server.objectUrls(ACCOUNT) }
}

type Elsewhere = (elsewhere: Device) => Promise<unknown>

describe.for<[string, (d: Device) => Bringing, Elsewhere]>([
  ['the folder that it goes into is put in the trash', taking('trip/b.txt', 'trip'), e => e.library.commit([{ e: 'folder', id: 'trip', g: 'trash', v: 5 }])],
  ['another computer brings the same file', taking('b.txt'), e => e.addFile('b', 'b.txt', 'new', [FKN_BACKEND])],
  ['the file gets another version', replacing('a'), async e => {
    await e.addFile('other', 'other.txt', 'their', [FKN_BACKEND])
    await e.library.commit([{ e: 'file', id: 'a', g: 'body', v: { contentId: 'c-other', modifiedAt: 7 } }])
  }],
  ['the file is put in the trash', replacing('a'), e => e.library.commit([{ e: 'file', id: 'a', g: 'trash', v: 5 }])],
])('nothing comes of it when %s', ([, stepOf, happens]) => {
  test('before', async () => {
    const { d, elsewhere, objects } = await setup()
    const step = stepOf(d)
    await happens(elsewhere)
    await d.library.sync()
    const [before, files] = [objects(), d.library.view().nodes.size]
    let isStored = false
    expect(await brings(d, step, async () => void (isStored = true))).toBeNull()
    expect([isStored, objects(), d.library.view().nodes.size]).toEqual([false, before, files])
  })

  test('while it is stored, and its bytes go again', async () => {
    const { d, elsewhere, objects } = await setup()
    let before: string[] = []
    expect(await brings(d, stepOf(d), async () => {
      const own = objects()
      await happens(elsewhere)
      before = objects().filter(url => !own.includes(url))
    })).toBeNull()
    await d.pass()
    const kept = [...d.library.view().contents.values()].flatMap(content => content.replicas.map(({ locator }) => locator))
    expect(objects().sort()).toEqual(kept.sort())
    expect(objects()).toEqual(expect.arrayContaining(before))
    expect([...d.library.view().nodes.values()].filter(isFile).map(node => node.name).sort()).toEqual([...elsewhere.library.view().nodes.values()].filter(isFile).map(node => node.name).sort())
  })
})

test('bytes that Drive has already are not stored again, unless another device removes them at that moment', async () => {
  const { d, elsewhere } = await setup()
  await d.addFile('b', 'b.txt', 'new', [FKN_BACKEND])
  await elsewhere.library.sync()
  let count = 0
  const counted = async () => void count++
  expect(await brings(d, taking('c.txt')(), counted)).toMatchObject({ content: 'c-b' })
  expect(count).toBe(0)
  await purge(d.parts, [...d.library.view().nodes.values()].filter(node => node.name === 'c.txt').map(({ id }) => id))
  await elsewhere.library.sync()

  await purge(elsewhere.parts, ['b'])
  const row = await brings(d, taking('c.txt')(), counted)
  expect(count).toBe(1)
  expect(isLeaving(d.library.view().contents.get('c-b')!)).toBe(true)
  await elsewhere.library.sync()
  await elsewhere.pass()
  expect(row?.content).not.toBe('c-b')
  expect(await elsewhere.read('c.txt')).toBe('new')
})

test('a second file of the same name and bytes is one of its own when the folder has the first one too', async () => {
  const { d } = await setup()
  await d.addFile('b', 'b.txt', 'new', [FKN_BACKEND])
  expect(await brings(d, taking('b.txt')(), undefined, undefined, id => id !== 'b')).toBeNull()
  expect(await brings(d, taking('b.txt')(), undefined, undefined, id => id === 'b')).toMatchObject({ content: 'c-b' })
  expect([...d.library.view().nodes.values()].filter(node => node.name === 'b.txt')).toHaveLength(2)
  // Now Drive has two, of which a folder may hold only the first.
  expect(await brings(d, taking('b.txt')(), undefined, undefined, id => id === 'b')).toMatchObject({ content: 'c-b' })
})

test('so is one of the same name that holds something else, or that is in the trash', async () => {
  const { d } = await setup()
  await d.addFile('b', 'b.txt', 'other', [FKN_BACKEND])
  expect(await brings(d, taking('b.txt')())).not.toBeNull()
  await d.library.commit([...d.library.view().nodes.values()].filter(node => node.name === 'b.txt').map(({ id }) => ({ e: 'file', id, g: 'trash', v: 5 })))
  expect(await brings(d, taking('b.txt')())).not.toBeNull()
})

test('a new version is not stored where a person has switched the file off, nor made there later', async () => {
  const { w, d } = await setup()
  const box = await d.storage.add(dav('Box', true, true))
  await d.addFile('b', 'b.txt', 'old', [box])
  await d.library.commit([{ e: 'content', id: 'c-b', g: 'omit', k: FKN_BACKEND, v: true }])
  const before = w.server.objectUrls(ACCOUNT)
  expect(await brings(d, replacing('b')(d))).not.toBeNull()
  await d.pass()
  expect(w.server.objectUrls(ACCOUNT)).toEqual(before)
  expect(d.library.view().contents.get(contentOf(d, 'b'))?.replicas.map(({ backendId }) => backendId)).toEqual([box])
  expect(await d.read('b.txt')).toBe('new')
})

test('no version has an id that was used before, though Drive has removed what had it', async () => {
  const { d } = await setup()
  for (const id of ['b', 'c']) await d.library.commit(newFile({ id, contentId: 'c-a', name: `${id}.txt`, parentId: null, modifiedAt: 1, addedAt: 1 }))
  const counting = () => {
    let count = 0
    return () => `${++count}`
  }
  const [first, second] = [await brings(d, replacing('a')(d), undefined, counting()), await brings(d, replacing('b')(d), undefined, counting())]
  expect(first?.content).not.toBe(second?.content)
  await purge(d.parts, ['a'])
  await d.pass()
  expect(d.library.isDeleted(first!.content)).toBe(true)
  await brings(d, replacing('c')(d), undefined, counting())
  expect([await d.read('b.txt'), await d.read('c.txt')]).toEqual(['new', 'new'])
})

test('a version that an older one took the place of is read from the trash, and leaves storage with it', async () => {
  const { d, objects } = await setup()
  await d.addFile('late', 'late.txt', 'written later', [FKN_BACKEND])
  await d.library.commit([{ e: 'file', id: 'late', g: 'body', v: { contentId: 'c-late', modifiedAt: 7 } }])
  const before = objects()
  await brings(d, replacing('late')(d))
  await d.pass()
  expect(await d.read('late.txt')).toBe('new')
  const trashed = [...d.library.view().nodes.values()].filter(node => node.trashedAt !== null)
  expect(trashed).toMatchObject([{ name: 'late.txt', contentId: 'c-late', modifiedAt: 7, trashedAt: 9 }])
  expect(objects()).toEqual(expect.arrayContaining(before))
  await purge(d.parts, trashed.map(({ id }) => id))
  await d.pass()
  expect(objects()).toHaveLength(2)
  expect(await d.read('late.txt')).toBe('new')
})
