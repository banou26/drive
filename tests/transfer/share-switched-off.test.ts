// A file that a person keeps off FKN has a copy there only for a link, of that link alone and saved together with it. So
// whatever stops a link half way leaves nothing of the file on FKN, and links to the same file never get in each other's way.
import type { Backend } from '../../src/backends/port'
import type { Draft } from '../../src/domain/ops'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { linkedOf, originalOf } from '../../src/domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { collect } from '../../src/transfer/collect'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT, gate } from '../library/helpers'
import { addPhoto } from './photo-rig'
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

/** The files of `NAMES` that a link has a copy of. */
const onFkn = (d: Device) => NAMES.filter(name => [...d.library.view().contents.keys()].some(id => originalOf(id) === `c-${name}`))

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

/** `parts` whose library takes `drafts` in as soon as it is asked what other devices have done. */
const changing = ({ library, ...parts }: ReturnType<typeof shareParts>, drafts: Draft[]) => {
  let stored: Promise<void> | undefined
  return { ...parts, library: { ...library, sync: () => (stored ??= library.commit(drafts)).then(library.sync) } }
}

const folder = { kind: 'folder', target: 'top' } as const

test('a file that is switched off on FKN is there only as the copy of a link, and still counts as switched off', async () => {
  const { w, d, parts, objects, before } = await setup()
  const id = await createShare(parts, folder)
  const list = (await manifestOf(w, d.library.view().shares.get(id)!))!
  const listed = list.files.find(({ name }) => name === 'one.txt')!
  expect(await textAnonymously(w, listed.locator, listed.key)).toBe('text of one')
  await d.pass()
  expect(onFkn(d)).toEqual(NAMES)
  expect(fknOf(d, 'c-one')).toBeUndefined()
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

// Its copy on FKN is on its way out, and another device may be about to remove it.
test('a link never hands out the FKN copy of a file that is switched off there', async () => {
  const { d, parts } = await setup([])
  await d.library.commit(['c-a', 'c-b'].map((id): Draft => ({ e: 'content', id, g: 'omit', k: FKN_BACKEND, v: true })))
  await shareFile(parts, 'b')
  const id = await createShare(parts, folder)
  const node = d.library.view().nodes.get('b')
  const opened = [...d.library.view().shares.get(id)!.exposed.map(([content]) => content), node && isFile(node) ? linkedOf(node) : '']
  expect(opened.map(originalOf)).toEqual(['c-a', 'c-b', 'c-b'])
})

test('files that are switched off on FKN while the link of their folder is made get copies of the link', async () => {
  const { w, d, parts } = await setup([])
  // A file of this type is looked at first, since it can be a photo.
  await addPhoto(d, 'raw', new TextEncoder().encode('raw'), { mime: 'application/octet-stream', name: 'raw' })
  await d.library.commit([{ e: 'file', id: 'raw', g: 'parent', v: 'top' }])
  const off = ['c-a', 'c-raw'].map((id): Draft => ({ e: 'content', id, g: 'omit', k: FKN_BACKEND, v: true }))
  const id = await createShare(changing(parts, off), folder)
  const { files } = (await manifestOf(w, d.library.view().shares.get(id)!))!
  expect(d.library.view().shares.get(id)!.exposed.map(([content]) => originalOf(content))).toEqual(files.map(({ name }) => (name === 'b.txt' ? null : `c-${name.replace('.txt', '')}`)))
  expect(await Promise.all(files.map(({ locator, key }) => textAnonymously(w, locator, key)))).toEqual(files.map(({ name }) => (name === 'raw' ? 'raw' : name[0]!.repeat(3))))
})

test('a file that is switched off on FKN as its own link is saved gets a copy of the link', async () => {
  const { w, d, parts } = await setup([])
  await shareFile(changing(parts, [{ e: 'content', id: 'c-a', g: 'omit', k: FKN_BACKEND, v: true }]), 'a')
  const node = d.library.view().nodes.get('a')
  const opened = node && isFile(node) ? linkedOf(node) : ''
  expect(originalOf(opened)).toBe('c-a')
  expect(await textAnonymously(w, ...pairOf(d, opened)!)).toBe('aaa')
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
    const id = await createShare(changing(parts, [{ e: 'file', id: 'one', g: 'parent', v: null }]), folder)
    expect(d.library.view().shares.get(id)?.count).toBe(5)
    expect(onFkn(d)).toEqual(['two', 'three', 'four'])
    expect(objects()).toHaveLength(before.length + 4)
  })
})

describe('two links to one file that is not on FKN', () => {
  const TWIN: Draft[] = [
    { e: 'file', id: 'twin', g: 'born', v: 1 },
    { e: 'file', id: 'twin', g: 'name', v: 'twin.txt' },
    { e: 'file', id: 'twin', g: 'parent', v: null },
    { e: 'file', id: 'twin', g: 'body', v: { contentId: 'c-one', modifiedAt: 1 } },
  ]

  /** What the link of a file opens. */
  const pairOfFile = (d: Device, id: string) => {
    const node = d.library.view().nodes.get(id)
    return node && isFile(node) ? pairOf(d, linkedOf(node))! : null
  }

  test('open and end each for itself, though two devices make them at the same moment', async () => {
    const { w, d, parts, objects, before } = await setup(['one'])
    await d.library.commit(TWIN)
    let writes!: ReturnType<typeof gate>
    let slow = false
    const away = await w.device({ files: files => (writes = gate(files, 'write', () => slow)).files })
    slow = true
    const making = shareFile(shareParts(w, away), 'twin')
    await writes.arrived
    const id = await createShare(parts, folder)
    writes.release()
    await making
    for (const each of [d, away]) await each.library.sync()
    const own = pairOfFile(d, 'twin')!
    const { locator, key } = (await manifestOf(w, d.library.view().shares.get(id)!))!.files.find(({ name }) => name === 'one.txt')!
    expect([await textAnonymously(w, ...own), await textAnonymously(w, locator, key)]).toEqual(['text of one', 'text of one'])
    await stopSharing(d.parts, 'twin')
    expect([await textAnonymously(w, ...own), await textAnonymously(w, locator, key)]).toEqual([null, 'text of one'])
    await endShare(d.parts, id)
    expect(objects()).toHaveLength(before.length)
    expect(await textAnonymously(w, locator, key)).toBe(null)
  })

  // The list of a folder takes a moment to store, in which the same file can get a link of its own.
  test('open and end each for itself when one is made while the list of the other is stored', async () => {
    const { w, d, parts } = await setup(['one'])
    const held = heldPut(d, 2)
    const making = createShare(parts, folder)
    await held.begun
    await shareFile(parts, 'one')
    const own = pairOfFile(d, 'one')!
    held.release()
    const id = await making
    const list = (await manifestOf(w, d.library.view().shares.get(id)!))!
    expect(list.files.map(({ locator }) => locator)).not.toContain(own[0])
    await stopSharing(d.parts, 'one')
    expect(await textAnonymously(w, ...own)).toBe(null)
    const { locator, key } = list.files.find(({ name }) => name === 'one.txt')!
    expect(await textAnonymously(w, locator, key)).toBe('text of one')
  })
})
