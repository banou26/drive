// A file that a person keeps off FKN has a copy there only while a link opens it. That copy is saved together with the
// link, so whatever stops a link half way leaves nothing of the file on FKN.
import type { Backend } from '../../src/backends/port'
import type { Draft } from '../../src/domain/ops'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { collect } from '../../src/transfer/collect'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT } from '../library/helpers'
import { fknOf, manifestOf, pairOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, storageWorld } from './storage-rig'

const WEEK = 7 * 24 * 60 * 60 * 1000
const NAMES = ['one', 'two', 'three', 'four']

/** Trip with two files on FKN, and `names`, which are only on Box and switched off on FKN. */
const setup = async (names = NAMES) => {
  const w = storageWorld()
  const d = await w.device()
  await tripTree(d)
  const box = await d.storage.add(dav('Box', true))
  for (const name of names) await d.addFile(name, `${name}.txt`, `text of ${name}`, [box], 'top')
  await d.library.commit(names.map((name): Draft => ({ e: 'content', id: `c-${name}`, g: 'omit', k: FKN_BACKEND, v: true })))
  const objects = () => w.server.objectUrls(ACCOUNT)
  return { w, d, box, parts: shareParts(w, d), objects, before: objects() }
}

const onFkn = (d: Device) => NAMES.filter(name => fknOf(d, `c-${name}`))

const wrapped = (d: Device, change: (backend: Backend) => Partial<Backend>) =>
  d.wraps.set(FKN_BACKEND, backend => ({ ...backend, ...change(backend) }))

/** Holds the `nth` new object on FKN back until `release`. */
const heldPut = (d: Device, nth = 1) => {
  const begun = Promise.withResolvers<void>()
  const open = Promise.withResolvers<void>()
  let puts = 0
  wrapped(d, backend => ({ put: async (...args) => {
    if (++puts === nth) {
      begun.resolve()
      await open.promise
    }
    return backend.put(...args)
  } }))
  return { begun: begun.promise, release: open.resolve }
}

const folder = { kind: 'folder', target: 'top' } as const

test('a file that is switched off on FKN is there while a link opens it, and still counts as switched off', async () => {
  const { w, d, parts, objects, before } = await setup()
  const id = await createShare(parts, folder)
  const list = (await manifestOf(w, d.library.view().shares.get(id)!))!
  const listed = list.files.find(({ name }) => name === 'one.txt')!
  expect(await textAnonymously(w, listed.locator, listed.key)).toBe('text of one')
  await d.pass()
  expect(onFkn(d)).toEqual(NAMES)
  expect(pairOf(d, 'c-one')).toEqual([listed.locator, listed.key])
  expect(d.library.view().contents.get('c-one')?.omitted).toEqual([FKN_BACKEND])
  await endShare(d.parts, id)
  await d.pass()
  expect(onFkn(d)).toEqual([])
  expect(objects()).toHaveLength(before.length)
  expect(d.library.view().contents.get('c-one')?.omitted).toEqual([FKN_BACKEND])
})

test('so is every file when the settings keep none on FKN', async () => {
  const { d, box, parts } = await setup([])
  await d.storage.setPrimary(box)
  await d.addFile('one', 'one.txt', 'text of one', [box], 'top')
  await expect(createShare({ ...parts, now: () => { throw new Error('No time.') } }, folder)).rejects.toThrow('No time.')
  expect(onFkn(d)).toEqual([])
  const id = await createShare(parts, folder)
  expect(onFkn(d)).toEqual(['one'])
  await endShare(d.parts, id)
  expect(onFkn(d)).toEqual([])
})

describe('nothing of it is left on FKN', () => {
  test('when the link of its folder cannot be made', async () => {
    const { d, parts, objects, before } = await setup()
    let puts = 0
    wrapped(d, backend => ({ put: (...args) => (++puts > 3 ? Promise.reject(platformError('quota', 'Storage quota exceeded')) : backend.put(...args)) }))
    await expect(createShare(parts, folder)).rejects.toMatchObject({ code: 'quota' })
    expect(onFkn(d)).toEqual([])
    expect(objects()).toEqual(before)
  })

  test('when its own link cannot be saved', async () => {
    const { d, parts, objects, before } = await setup()
    const refused = (drafts: readonly Draft[]) => drafts.some(({ g }) => g === 'share')
    const commit = (drafts: readonly Draft[]) => (refused(drafts) ? Promise.reject(platformError('quota', 'Storage quota exceeded')) : d.library.commit(drafts))
    await expect(shareFile({ ...parts, library: { ...d.library, commit } }, 'one')).rejects.toMatchObject({ code: 'quota' })
    expect(onFkn(d)).toEqual([])
    expect(objects()).toEqual(before)
  })

  test('when the tab is closed while the link is made, but for objects that go after a week', async () => {
    const { w, d, parts, objects, before } = await setup()
    const held = heldPut(d, 4)
    void createShare(parts, folder).catch(() => {})
    await held.begun
    d.library.close()
    const next = await w.device()
    expect(onFkn(next)).toEqual([])
    expect(objects().length).toBeGreaterThan(before.length)
    await collect({ ...next.parts, journal: createMemoryJobStore() }, w.server.time() + WEEK)
    expect(objects()).toEqual(before)
  })

  test('when it was moved out while the link was made', async () => {
    const { d, parts, objects, before } = await setup()
    const id = await createShare(parts, folder, undefined, async run => {
      await d.library.commit([{ e: 'file', id: 'one', g: 'parent', v: null }])
      return run()
    })
    expect(d.library.view().shares.get(id)?.count).toBe(5)
    expect(onFkn(d)).toEqual(['two', 'three', 'four'])
    expect(objects()).toHaveLength(before.length + 4)
  })
})

describe('a content has one FKN copy, whoever makes it first', () => {
  const TWIN: Draft[] = [
    { e: 'file', id: 'twin', g: 'born', v: 1 },
    { e: 'file', id: 'twin', g: 'name', v: 'twin.txt' },
    { e: 'file', id: 'twin', g: 'parent', v: null },
    { e: 'file', id: 'twin', g: 'body', v: { contentId: 'c-one', modifiedAt: 1 } },
  ]

  test.for([
    ['a file', (parts: ReturnType<typeof shareParts>) => shareFile(parts, 'one')],
    ['a folder', (parts: ReturnType<typeof shareParts>) => createShare(parts, folder)],
  ] as const)('the link of %s opens the one that another device has made meanwhile', async ([, make]) => {
    const { w, d, parts, objects, before } = await setup(['one'])
    await d.library.commit(TWIN)
    const held = heldPut(d)
    const making = make(parts)
    await held.begun
    const away = await w.device()
    await shareFile(shareParts(w, away), 'twin')
    const theirs = pairOf(away, 'c-one')!
    held.release()
    const id = await making
    expect(pairOf(d, 'c-one')).toEqual(theirs)
    const share = id && d.library.view().shares.get(id)
    if (share) expect((await manifestOf(w, share))!.files.map(({ locator }) => locator)).toContain(theirs[0])
    expect(objects()).toHaveLength(before.length + (share ? 2 : 1))
  })

  // The list of a folder takes a moment to store, in which the same file can get a link of its own.
  test('a file shared by itself while the list of its folder is stored has the copy that both open', async () => {
    const { w, d, parts, objects, before } = await setup(['one'])
    const held = heldPut(d, 2)
    const making = createShare(parts, folder)
    await held.begun
    await shareFile(parts, 'one')
    const own = pairOf(d, 'c-one')!
    held.release()
    const id = await making
    const list = (await manifestOf(w, d.library.view().shares.get(id)!))!
    expect(pairOf(d, 'c-one')).toEqual(own)
    expect(list.files.map(({ locator }) => locator)).toContain(own[0])
    expect(objects()).toHaveLength(before.length + 2)
    await stopSharing(d.parts, 'one')
    expect(await textAnonymously(w, ...own)).toBe('text of one')
  })
})
