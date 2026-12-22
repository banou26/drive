// A tab closes, a connection drops and other devices act in the middle of any step of a removal. None of that may take a
// file that is still wanted, or leave a copy that is not.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { leaveCopy } from '../../src/transfer/policy'
import { purge, purgeTrash } from '../../src/transfer/purge'
import { createUploads } from '../../src/transfer/uploads'
import { gate, KEY } from '../library/helpers'
import { fakeMedia } from '../media/fake'
import { nobody, phases, picked, until } from './helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from './storage-rig'

const HOUR = 60 * 60_000

type World = ReturnType<typeof storageWorld>
type Device = Awaited<ReturnType<World['device']>>

/** Begins a pass and closes the tab once a first copy is removed, before that can be stored. */
const cutShort = async (d: Device, backendId: string) => {
  let removed = () => {}
  const removing = new Promise<void>(resolve => { removed = resolve })
  d.wraps.set(backendId, backend => ({ ...backend, remove: async replica => {
    await backend.remove(replica)
    removed()
    return new Promise<never>(() => {})
  } }))
  void d.pass()
  await removing
  d.reconciler().close()
  d.library.close()
}

/** An uploader on `d` whose hashes wait for `counted`. */
const uploader = (w: World, d: Device, counted: Promise<void> = Promise.resolve()) => {
  const media = fakeMedia()
  return createUploads({
    library: d.library, backends: d.backends, journal: createMemoryJobStore(), tabId: 'tab', presence: nobody,
    quota: () => null, refreshQuota: async () => {}, now: w.server.time,
    media: { ...media, hash: async (file, signal) => {
      await counted
      return media.hash(file, signal)
    } },
  })
}

const FILE = new File(['one'], 'a.txt', { type: 'text/plain', lastModified: 1_700_000_000_000 })

/** A second file over a stored content, as an upload of the same bytes makes. */
const linked = (contentId: string): Draft[] => [
  { e: 'file', id: 'kept', g: 'born', v: 1 },
  { e: 'file', id: 'kept', g: 'name', v: 'kept.txt' },
  { e: 'file', id: 'kept', g: 'parent', v: null },
  { e: 'file', id: 'kept', g: 'body', v: { contentId, modifiedAt: 1 } },
]

describe('a file stored again where the library still names the copy that was removed', () => {
  const setup = async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Nas', false))
    await d.storage.setPrimary(box)
    await d.addFile('f1', 'a.txt', 'one', [box])
    return { w, d, box }
  }

  test('is not taken for that copy while its upload is still being saved on another device', async () => {
    const { w, d, box } = await setup()
    let slow = false
    let writes!: ReturnType<typeof gate>
    const laptop = await w.device({ files: files => {
      writes = gate(files, 'write', path => slow && path.startsWith('v2/log/'))
      return writes.files
    } })
    const third = await w.device()
    await purge(d.parts, ['f1'])
    await cutShort(d, box)
    expect(pathsOf(w.storeOf(box))).toEqual([])

    await laptop.library.sync()
    slow = true
    const uploads = uploader(w, laptop)
    await uploads.add(picked([FILE]), null)
    await writes.arrived
    await third.library.sync()
    await third.pass()
    writes.release()
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    uploads.close()
    expect(await laptop.read('a.txt')).toBe('one')
  })

  test('is not taken for it on the same device after a reload, while its hash is still counted', async () => {
    const { w, d: first, box } = await setup()
    // That of a file taken over from a listing is not known, and only a known one makes an upload wait for its own.
    await first.library.commit([{ e: 'content', id: 'c-f1', g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } }])
    await purge(first.parts, ['f1'])
    await cutShort(first, box)
    const d = await w.device()
    let counted = () => {}
    const uploads = uploader(w, d, new Promise<void>(resolve => { counted = resolve }))
    await uploads.add(picked([FILE]), null)
    await until(uploads, () => phases(uploads).every(phase => phase === 'stored'))
    await d.pass()
    counted()
    await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
    uploads.close()
    expect(await d.read('a.txt')).toBe('one')
  })

  test.for([['copied', false], ['renamed', true]] as const)('is not taken for it when it is %s there, which is still being saved', async ([, renamed]) => {
    const { w, d, box } = await setup()
    await purge(d.parts, ['f1'])
    await cutShort(d, box)
    const [laptop, third] = [await w.device(), await w.device()]
    await laptop.addFile('f2', renamed ? 'b.txt' : 'a.txt', 'two', [renamed ? box : FKN_BACKEND])
    if (renamed) await laptop.library.commit([{ e: 'file', id: 'f2', g: 'name', v: 'a.txt' }])
    const no = () => Promise.reject(platformError('not-found', 'no'))
    third.wraps.set(box, backend => ({ ...backend, put: no, move: no }))
    const meanwhile = async <T>(stored: T): Promise<T> => {
      await third.library.sync()
      await third.pass()
      return stored
    }
    laptop.wraps.set(box, backend => ({
      ...backend,
      remove: no,
      put: (...args) => backend.put(...args).then(meanwhile),
      move: (...args) => backend.move!(...args).then(meanwhile),
    }))
    await laptop.pass()
    expect(textAt(w.storeOf(box), replicaOn(laptop.library, 'c-f2', box)?.locator ?? '')).toBe('two')
  })

  test('waits while copies that are leaving have both names it could get', async () => {
    const { w, d, box } = await setup()
    await d.addFile('f2', 'a.txt', 'two', [FKN_BACKEND])
    await purge(d.parts, ['f1'])
    const given = { backendId: box, locator: 'a (f2).txt', encrypted: false, storedSize: 3 }
    await d.library.commit(leaveCopy(d.library.view().contents.get('c-f2')!, given))
    d.wraps.set(box, backend => ({ ...backend, remove: () => Promise.reject(platformError('denied', 'no')) }))
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
    d.wraps.clear()
    for (let round = 0; round < 2; round++) {
      await w.server.advance(HOUR)
      await d.pass()
    }
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
    expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')
  })
})

test('bytes on FKN that an older tab makes a file over in the middle of a round stay', async () => {
  const w = storageWorld()
  const [d, tab] = [await w.device(), await w.device()]
  const ids = Array.from({ length: 8 }, (_, index) => `f${index}`)
  for (const id of ids) await d.addFile(id, `${id}.txt`, id, [FKN_BACKEND])
  await tab.library.sync()
  let made: Promise<void> | null = null
  d.wraps.set(FKN_BACKEND, backend => ({ ...backend, remove: async replica => {
    await (made ??= tab.library.commit(linked('c-f7')).then(() => w.server.advance(1_000)))
    await backend.remove(replica)
  } }))
  await purge(d.parts, ids)
  await d.pass()
  expect(await d.read('kept.txt')).toBe('f7')
})

test.for([['a new copy', false], ['a copy under a new name', true]] as const)(
  '%s goes when another device deletes the file for good while it is being saved', async ([, renamed]) => {
    const w = storageWorld()
    const d = await w.device()
    let slow = false
    let writes!: ReturnType<typeof gate>
    const away = await w.device({ files: files => {
      writes = gate(files, 'write', path => slow && path.startsWith('v2/log/'))
      return writes.files
    } })
    const box = await d.storage.add(dav('Box', false, true))
    await d.addFile('f1', 'a.txt', 'one', renamed ? [box] : [FKN_BACKEND])
    if (renamed) await d.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
    await away.library.sync()
    slow = true
    const passing = away.pass()
    await writes.arrived
    await purge(d.parts, ['f1'])
    await d.pass()
    writes.release()
    await passing
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect((await w.look()).view().contents.size).toBe(0)
  })

test('a copy that another device moves in the middle of a round goes from its new place', async () => {
  const w = storageWorld()
  const [d, away] = [await w.device(), await w.device()]
  const box = await d.storage.add(dav('Box', false))
  await d.addFile('f1', 'a.txt', 'one', [box])
  await away.library.sync()
  let moved: Promise<void> | null = null
  const move = async () => {
    await w.storeOf(box).store.put('b.txt', new Blob(['one']))
    await away.library.commit([{ e: 'content', id: 'c-f1', g: 'replica', k: box, v: { locator: 'b.txt', encrypted: false, storedSize: 3 } }])
    await d.library.sync()
  }
  d.wraps.set(box, backend => ({ ...backend, remove: async replica => {
    await backend.remove(replica)
    await (moved ??= move())
  } }))
  await purge(d.parts, ['f1'])
  await d.pass()
  expect(pathsOf(w.storeOf(box))).toEqual([])
  expect(d.library.view().contents.size).toBe(0)
})

test('the trash is not emptied without a connection, since another device may have restored a file', async () => {
  const w = storageWorld()
  let out = false
  const d = await w.device({ files: files => ({
    ...files,
    list: () => (out ? Promise.reject(platformError('unavailable', 'offline')) : files.list()),
  }) })
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
  await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 1 }])
  out = true
  await expect(purgeTrash(d.parts, ['f1'])).rejects.toMatchObject({ code: 'unavailable' })
  expect(d.library.view().nodes.has('f1')).toBe(true)
  out = false
  await purgeTrash(d.parts, ['f1'])
  expect(d.library.view().nodes.size).toBe(0)
})
