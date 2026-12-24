// A tab closes, a connection drops and other devices act in the middle of any step of a removal. None of that may take a
// file that is still wanted, or leave a copy that is not.
import type { Draft } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { markGone, placeFor } from '../../src/transfer/policy'
import { purge, purgeTrash } from '../../src/transfer/purge'
import { createUploads } from '../../src/transfer/uploads'
import { gate, KEY } from '../library/helpers'
import { fakeMedia } from '../media/fake'
import { nobody, phases, picked, until } from './helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from './storage-rig'

const HOUR = 60 * 60 * 1000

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

  test('is not taken for it by a device that has not heard yet that this one has removed it', async () => {
    const { w, d: first, box } = await setup()
    await purge(first.parts, ['f1'])
    let slow = false
    let writes!: ReturnType<typeof gate>
    const d = await w.device({ files: files => {
      writes = gate(files, 'write', path => slow && path.startsWith('v2/log/'))
      return writes.files
    } })
    const away = await w.device()
    slow = true
    const passing = d.pass()
    await writes.arrived
    const uploads = uploader(w, d)
    await uploads.add(picked([FILE]), null)
    await new Promise(resolve => setTimeout(resolve, 20))
    await away.pass()
    writes.release()
    await passing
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

// The upload looks before the deletion is stored and hears nothing of it, so the pass has to look after that.
test.for([
  ['before the pass begins', true],
  ['while the pass looks', false],
] as const)('bytes deleted %s that an upload on another device makes a file over before that is stored stay', async ([, isEarly]) => {
  const w = storageWorld()
  let slow = false
  const [listed, looked, saved] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const d = await w.device({ files: files => ({
    ...files,
    list: async () => {
      const found = await files.list()
      if (slow) {
        listed.resolve()
        await looked.promise
      }
      return found
    },
    write: async (...args) => {
      if (slow) await saved.promise
      return files.write(...args)
    },
  }) })
  for (const [id, text] of [['f0', 'old'], ['f1', 'one']] as const) await d.addFile(id, `${id}.txt`, text, [FKN_BACKEND])
  await purge(d.parts, ['f0'])
  const away = await w.device()
  slow = true
  const early = isEarly ? purge(d.parts, ['f1']) : null
  const removing = d.pass()
  await Promise.race([listed.promise, new Promise(resolve => setTimeout(resolve, 20))])
  const deleting = early ?? purge(d.parts, ['f1'])
  const uploads = uploader(w, away)
  await uploads.add(picked([FILE]), null)
  await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
  uploads.close()
  looked.resolve()
  saved.resolve()
  await Promise.all([deleting, removing])
  slow = false
  for (const each of [d, away, d]) {
    await each.library.sync()
    await each.pass()
  }
  expect(await away.read('a.txt')).toBe('one')
})

test.for([
  ['while a removal waits for the others', false],
  ['just before the connection of the one that removes is lost', true],
] as const)('a copy that another device stores %s is not forgotten', async ([, isLost]) => {
  const w = storageWorld()
  const away = await w.device()
  let [box, isStored, isOut] = ['', false, false]
  const d = await w.device({
    files: files => ({ ...files, list: () => (isOut ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }),
    settle: async () => {
      if (isStored) return
      isStored = true
      await w.storeOf(box).store.put('a.txt', new Blob(['one']))
      await away.library.commit([{ e: 'content', id: 'c-f1', g: 'replica', k: box, v: { locator: 'a.txt', encrypted: false, storedSize: 3 } }])
      isOut = isLost
    },
  })
  const nas = await d.storage.add(dav('Nas', false))
  box = await d.storage.add(dav('Box', false))
  await d.addFile('f1', 'a.txt', 'one', [nas])
  await purge(d.parts, ['f1'])
  await d.pass()
  isOut = false
  await d.library.sync()
  await d.pass()
  expect(pathsOf(w.storeOf(box))).toEqual([])
  expect((await w.look()).view().contents.size).toBe(0)
})

// The content is still leaving, since one of its copies is on storage that is out. So the device goes on where it was.
test.for([
  ['a file that the person has saved there since', false],
  ['an upload that is stored there and not yet saved', true],
] as const)('a device that was asleep does not take %s for the copy that another one has removed', async ([, uploaded]) => {
  const w = storageWorld()
  const [asleep, d] = [await w.device(), await w.device()]
  const [nas, box] = [await d.storage.add(dav('Nas', false)), await d.storage.add(dav('Box', false))]
  await d.addFile('f1', 'a.txt', 'one', [nas, box])
  await purge(d.parts, ['f1'])
  await asleep.library.sync()
  w.storeOf(box).state.fail = 'unavailable'
  await d.pass()
  expect(pathsOf(w.storeOf(nas))).toEqual([])
  await w.server.advance(60 * 60_000)
  if (uploaded) {
    d.wraps.set(nas, backend => ({ ...backend, put: async (...args) => {
      const stored = await backend.put(...args)
      await asleep.pass()
      return stored
    } }))
    await d.addFile('f2', 'a.txt', 'two', [nas])
  } else {
    await w.storeOf(nas).store.put('a.txt', new Blob(['two']))
    await asleep.pass()
  }
  expect(textAt(w.storeOf(nas), 'a.txt')).toBe('two')
})

// Two devices have begun to copy one file to the same storage. One copy is made, given up and removed before the other lands.
test.for([
  ['deleted for good', false, false],
  ['deleted for good in a tab that is closed by then', false, true],
  ['switched off', true, false],
] as const)('a second copy that lands where the first was goes too when that one was %s', async ([, switched, closed]) => {
  const w = storageWorld()
  const [removed, over] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const d = await w.device({ settle: () => {
    removed.resolve()
    return over.promise
  } })
  const away = await w.device()
  const box = await d.storage.add(dav('Box', false, true))
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
  await away.library.sync()
  let removing: Promise<void> | undefined
  away.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
    await d.pass()
    await (switched ? createProviders(d.parts).set('f1', box, false) : purge(d.parts, ['f1']))
    removing = d.pass()
    await removed.promise
    expect(pathsOf(w.storeOf(box))).toEqual([])
    if (closed) d.library.close()
    return backend.put(...args)
  } }))
  await away.pass()
  over.resolve()
  await removing
  expect(pathsOf(w.storeOf(box))).toEqual([])
  expect((await w.look()).view().contents.size).toBe(switched ? 1 : 0)
})

test('it goes too when it lands before the others can hear that the first is removed', async () => {
  const w = storageWorld()
  const d = await w.device()
  let looks = Number.NaN
  const away = await w.device({ files: files => ({ ...files, list: async () => {
    // The first look is that after the copy, the second that before the removals.
    if (++looks === 2) await d.library.commit([markGone({ contentId: 'c-f1', replica: replicaOn(d.library, 'c-f1', box)! }, true)])
    return files.list()
  } }) })
  const box = await d.storage.add(dav('Box', false, true))
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
  await away.library.sync()
  away.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
    await d.pass()
    await purge(d.parts, ['f1'])
    await w.storeOf(box).store.remove('a.txt')
    looks = 0
    return backend.put(...args)
  } }))
  await away.pass()
  expect(looks).toBeGreaterThan(1)
  expect(pathsOf(w.storeOf(box))).toEqual([])
})

test('a new file can have the name as soon as the old content has ended here, though no other device has heard of that', async () => {
  const w = storageWorld()
  let writes!: ReturnType<typeof gate>
  let slow = false
  const d = await w.device({ files: files => (writes = gate(files, 'write', () => slow)).files, settle: async () => { slow = true } })
  const away = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  await d.storage.setPrimary(nas)
  await d.addFile('f1', 'a.txt', 'one', [nas])
  await purge(d.parts, ['f1'])
  const passing = d.pass()
  await writes.arrived
  const uploads = uploader(w, d)
  await uploads.add(picked([new File(['two'], 'a.txt')]), null)
  await until(uploads, () => phases(uploads).every(phase => phase === 'stored'))
  await away.library.sync()
  expect(away.library.view().contents.has('c-f1')).toBe(true)
  await away.pass()
  writes.release()
  await passing
  await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
  uploads.close()
  expect([textAt(w.storeOf(nas), 'a.txt'), await d.read('a.txt')]).toEqual(['two', 'two'])
})

test('a tag serves again for a copy that is tried again, until a content names its place', async () => {
  const w = storageWorld()
  const d = await w.device()
  const nas = await d.storage.add(dav('Nas', false))
  const place = { path: 'a.txt', tag: 'f1234567' }
  expect(placeFor(d.library.view(), nas, place)).toEqual({ ...place, taken: false })
  await d.addFile('f1', 'a (f1234567).txt', 'one', [nas])
  expect(placeFor(d.library.view(), nas, place)).toEqual({ path: 'a.txt', taken: false })
})

// Each of them makes a name of its own beside the taken one, though it is the same file.
test('a copy that one device takes back does not take away the one that another has just moved to that name', async () => {
  const w = storageWorld()
  const [d, away] = [await w.device(), await w.device()]
  const box = await d.storage.add(dav('Box', false, true))
  await d.addFile('f0', 'b.txt', 'other file', [FKN_BACKEND, box])
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
  await away.library.sync()
  await away.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
  const [taking, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  away.wraps.set(box, backend => ({ ...backend, remove: async replica => {
    taking.resolve()
    await held.promise
    await backend.remove(replica)
  } }))
  // This device has not heard of the new name yet and makes its copy under the old one.
  await w.storeOf(box).store.put('a.txt', new Blob(['one']))
  await d.library.commit([{ e: 'content', id: 'c-f1', g: 'replica', k: box, v: { locator: 'a.txt', encrypted: false, storedSize: 3 } }])
  const passing = away.pass()
  await taking.promise
  await d.library.sync()
  await d.pass()
  held.resolve()
  await passing
  expect(replicaOn(d.library, 'c-f1', box)?.locator).toMatch(/^b \(.*\)\.txt$/)
  expect(textAt(w.storeOf(box), replicaOn(d.library, 'c-f1', box)!.locator)).toBe('one')
})

const FOLDER = { kind: 'local', name: 'Folder', encrypted: false, mirror: true } as const

test('in a folder on this device, a copy made for nothing is told from what the person saved there since', async () => {
  const w = storageWorld()
  const [d, away] = [await w.device(), await w.device()]
  const box = await d.storage.add(FOLDER)
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND])
  await away.library.sync()
  d.wraps.set(box, backend => ({ ...backend, put: async (...args) => {
    const stored = await backend.put(...args)
    await w.storeOf(box).store.put('a.txt', new Blob(['two']))
    await purge(away.parts, ['f1'])
    return stored
  } }))
  await d.pass()
  expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')
})

test.for([
  ['a new copy', 'made', dav('Box', false, true), 0],
  ['a new copy whose storage goes away then', 'made', dav('Box', false, true), 1],
  ['a new copy that the person asked for', 'switched on', dav('Box', false), 0],
  ['a copy under a new name', 'renamed', dav('Box', false, true), 0],
  ['a new copy in a folder on this device', 'made', FOLDER, 0],
  ['a copy under a new name in a folder on this device', 'renamed', FOLDER, 0],
] as const)(
  '%s goes when another device deletes the file for good while it is being saved', async ([, how, config, failures]) => {
    const w = storageWorld()
    const d = await w.device()
    let slow = false
    let writes!: ReturnType<typeof gate>
    const away = await w.device({ files: files => {
      writes = gate(files, 'write', path => slow && path.startsWith('v2/log/'))
      return writes.files
    } })
    const box = await d.storage.add(config)
    await d.addFile('f1', 'a.txt', 'one', how === 'renamed' ? [box] : [FKN_BACKEND])
    if (how === 'renamed') await d.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
    await away.library.sync()
    slow = true
    let left: number = failures
    away.wraps.set(box, backend => ({ ...backend, remove: (...args) => (left-- > 0 ? Promise.reject(platformError('unavailable', 'Down')) : backend.remove(...args)) }))
    const passing = how === 'switched on' ? createProviders(away.parts).set('f1', box, true) : away.pass()
    await writes.arrived
    await purge(d.parts, ['f1'])
    // A folder is only on the device that made the copy.
    if (config.kind !== 'local') await d.pass()
    writes.release()
    await passing
    await d.library.sync()
    await d.pass()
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

test('a removal that is still under way on another device takes no new file of the same name and size', async () => {
  const w = storageWorld()
  const slow = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  const away = await w.device()
  const d = await w.device({ settle: () => {
    slow.resolve()
    return away.reconciler().idle()
  } })
  const box = await d.storage.add(dav('Box', false))
  await d.addFile('f1', 'a.txt', 'one', [box])
  await purge(d.parts, ['f1'])
  await away.library.sync()
  away.wraps.set(box, backend => ({ ...backend, remove: async replica => {
    asked.resolve()
    await slow.promise
    await backend.remove(replica)
  } }))
  const removing = away.pass()
  await asked.promise
  await d.pass()
  await d.addFile('f2', 'a.txt', 'two', [box])
  slow.resolve()
  await removing
  expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')
})

/** One device has removed `a.txt` and waits. What another then begins there takes until `late`. */
const waiting = async () => {
  const w = storageWorld()
  const [removed, waited, late] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const d = await w.device({ settle: () => {
    removed.resolve()
    return waited.promise
  } })
  const away = await w.device()
  const box = await d.storage.add(dav('Box', false))
  await d.addFile('f1', 'a.txt', 'one', [box])
  await purge(d.parts, ['f1'])
  const passing = d.pass()
  await removed.promise
  await away.library.sync()
  const begun: string[] = []
  const asked = Promise.withResolvers<void>()
  away.wraps.set(box, backend => ({ ...backend, remove: async replica => {
    begun.push(replica.locator)
    asked.resolve()
    await late.promise
    await backend.remove(replica)
  } }))
  return { w, d, away, box, passing, waited, late, begun, asked }
}

test('nor does one that another device would begin in the last moment before the name is free', async () => {
  const { w, d, away, box, passing, waited, late, asked } = await waiting()
  const removing = away.pass()
  await Promise.race([asked.promise, removing])
  waited.resolve()
  await passing
  await d.addFile('f2', 'a.txt', 'two', [box])
  late.resolve()
  await removing
  expect(textAt(w.storeOf(box), 'a.txt')).toBe('two')
})

test('what a tab had removed when it was closed is not removed again, and its name is free after all', async () => {
  const { w, d, away, box, begun } = await waiting()
  d.library.close()
  await away.pass()
  expect(begun).toEqual([])
  expect(away.library.view().contents.size).toBe(0)
  expect(placeFor(away.library.view(), box, { path: 'a.txt' })).toEqual({ path: 'a.txt', taken: false })
  expect((await w.look()).view().contents.size).toBe(0)
})

// Only what this device has just made is looked at again: of any other copy it cannot say what has become of its name since.
test.for([
  ['cannot be reached at first', 1], ['cannot be reached at all', 100],
] as const)('a device that wakes up while its storage %s takes no file that lies at an old name by then', async ([, failures]) => {
  const w = storageWorld()
  const [asleep, d] = [await w.device(), await w.device()]
  const nas = await asleep.storage.add(dav('Nas', false))
  await asleep.addFile('f1', 'a.txt', 'one', [nas])
  await asleep.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
  await d.library.sync()
  await d.pass()
  expect(pathsOf(w.storeOf(nas))).toEqual(['b.txt'])
  await w.server.advance(5 * HOUR)
  await w.storeOf(nas).store.put('a.txt', new Blob(['two']))
  let left: number = failures
  const failing = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A) =>
    (left-- > 0 ? Promise.reject(platformError('unavailable', 'Down')) : call(...args))
  asleep.wraps.set(nas, backend => ({ ...backend, move: failing(backend.move!), remove: failing(backend.remove) }))
  await asleep.pass()
  await d.library.sync()
  await d.pass()
  expect(textAt(w.storeOf(nas), 'a.txt')).toBe('two')
})

// The lid closes after the copy is stored, before the look at the other devices that follows. By the time it is opened they
// may have deleted the file, and its name may be that of a new one.
test.for([
  ['copied', 'asked once it is awake'], ['copied', 'answered before'], ['renamed', 'asked once it is awake'], ['renamed', 'answered before'],
] as const)('a device that sleeps right after it has %s a file takes no new one of that name, the look %s', async ([how, when]) => {
  const w = storageWorld()
  const [closed, opened] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let state = 'awake'
  const laptop = await w.device({ files: files => ({ ...files, list: async () => {
    if (state !== 'tired') return files.list()
    state = 'slept'
    const answer = when === 'answered before' ? await files.list() : null
    closed.resolve()
    await opened.promise
    return answer ?? files.list()
  } }) })
  const desk = await w.device()
  const nas = await laptop.storage.add(dav('Nas', false, true))
  await laptop.addFile('f1', how === 'renamed' ? 'old.txt' : 'a.txt', 'one', how === 'renamed' ? [FKN_BACKEND, nas] : [FKN_BACKEND])
  if (how === 'renamed') await laptop.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'a.txt' }])
  const { commit } = laptop.library
  laptop.library.commit = async drafts => {
    await commit(drafts)
    if (state === 'awake' && drafts.some(draft => draft.e === 'content' && draft.id === 'c-f1' && draft.g === 'replica' && draft.v)) state = 'tired'
  }
  const passing = laptop.pass()
  await closed.promise
  await desk.library.sync()
  await purge(desk.parts, ['f1'])
  await desk.pass()
  expect(pathsOf(w.storeOf(nas))).toEqual([])
  await w.server.advance(5 * HOUR)
  await w.storeOf(nas).store.put('a.txt', new Blob(['two']))
  opened.resolve()
  await passing
  expect(textAt(w.storeOf(nas), 'a.txt')).toBe('two')
})

test('a device without the folder leaves nothing behind for a copy that was moved there long ago', async () => {
  const w = storageWorld()
  const [phone, d] = [await w.device(), await w.device()]
  const folder = await d.storage.add(FOLDER)
  const denied = () => Promise.reject(platformError('denied', 'This folder is not open in this browser'))
  phone.wraps.set(folder, backend => ({ ...backend, put: denied, move: denied, remove: denied, open: denied }))
  await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, folder])
  await phone.library.sync()
  await phone.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
  await phone.pass()
  await d.library.sync()
  await d.pass()
  await w.server.advance(HOUR)
  await phone.fire(HOUR)
  const { contents } = (await w.look()).view()
  expect([pathsOf(w.storeOf(folder)), [...contents.keys()]]).toEqual([['b.txt'], ['c-f1']])
})

test('a file that is deleted for good right after its copy was made in a folder on this device is forgotten', async () => {
  const w = storageWorld()
  const gone = Promise.withResolvers<void>()
  const d = await w.device({ recheck: () => gone.promise })
  const folder = await d.storage.add(FOLDER)
  const ids = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']
  for (const id of ids) await d.addFile(id, `${id}.txt`, `text of ${id}`, [FKN_BACKEND])
  let puts = 0
  let deleted = ''
  d.wraps.set(folder, backend => ({ ...backend, put: async (...args) => {
    if (++puts === ids.length) {
      deleted = ids.find(id => replicaOn(d.library, `c-${id}`, folder))!
      await purge(d.parts, [deleted])
    }
    return backend.put(...args)
  } }))
  d.library.subscribe(() => {
    if (deleted && !d.library.view().contents.has(`c-${deleted}`)) gone.resolve()
  })
  await d.pass()
  expect([pathsOf(w.storeOf(folder)).length, (await w.look()).view().contents.size]).toEqual([5, 5])
})

test('a copy that comes back to a storage while the content is still on another one is removed there again', async () => {
  const w = storageWorld()
  const d = await w.device()
  const [box, nas] = [await d.storage.add(dav('Box', false)), await d.storage.add(dav('Nas', false))]
  await d.addFile('f1', 'a.txt', 'one', [box, nas])
  w.storeOf(nas).state.fail = 'unavailable'
  await purge(d.parts, ['f1'])
  await d.pass()
  expect([pathsOf(w.storeOf(box)), d.library.view().contents.get('c-f1')?.replicas.length]).toEqual([[], 1])
  await w.storeOf(box).store.put('a.txt', new Blob(['one']))
  await d.library.commit([{ e: 'content', id: 'c-f1', g: 'replica', k: box, v: { locator: 'a.txt', encrypted: false, storedSize: 3 } }])
  await d.pass()
  expect(pathsOf(w.storeOf(box))).toEqual([])
})

test('a folder on this device waits for no other device', async () => {
  const w = storageWorld()
  let waits = 0
  const d = await w.device({ settle: async () => waits++ })
  const box = await d.storage.add(FOLDER)
  await d.addFile('f1', 'a.txt', 'one', [box])
  await purge(d.parts, ['f1'])
  await d.pass()
  expect([pathsOf(w.storeOf(box)), d.library.view().contents.size, waits]).toEqual([[], 0, 0])
})

test('one that is removed from such a folder just before the connection is lost is forgotten later', async () => {
  const w = storageWorld()
  let isOut = false
  const d = await w.device({
    files: files => ({ ...files, list: () => (isOut ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }),
  })
  const box = await d.storage.add(FOLDER)
  await d.addFile('f1', 'a.txt', 'one', [box])
  await purge(d.parts, ['f1'])
  d.wraps.set(box, backend => ({ ...backend, remove: async (...args) => {
    await backend.remove(...args)
    isOut = true
  } }))
  await d.pass()
  expect(d.library.view().contents.size).toBe(1)
  isOut = false
  await d.library.sync()
  await d.pass()
  expect([pathsOf(w.storeOf(box)), d.library.view().contents.size]).toEqual([[], 0])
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
