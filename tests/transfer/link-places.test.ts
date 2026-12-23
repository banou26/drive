// Whoever opens a link must not learn where a photo was taken unless the person chose to say so, so a photo that says it
// is shared as a copy without it. Only the link needs that copy, so it has to go with the link, or with the photo.
import type { Backend } from '../../src/backends/port'
import type { Draft } from '../../src/domain/ops'
import type { FileNode, Media } from '../../src/domain/types'
import type { Device } from './photo-rig'

import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createCrawl } from '../../src/app/crawl'
import { hashFile } from '../../src/crypto/sha256'
import { parseShare } from '../../src/domain/share-codec'
import { exposure, includesPlaces, isPhoto, linkedOf, originalOf } from '../../src/domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { readHeifExif } from '../../src/media/heif'
import { platformError } from '../../src/platform/port'
import { collect } from '../../src/transfer/collect'
import { createShare, endShare, resumeEnding } from '../../src/transfer/collection-share'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { purge } from '../../src/transfer/purge'
import { mayHavePlace, shareFile, stopSharing } from '../../src/transfer/reshare'
import { linkOf } from '../../src/ui/sharing/share-link'
import { ACCOUNT, folder } from '../library/helpers'
import { addPhoto } from './photo-rig'
import { fknOf, manifestOf, openAnonymously, pairOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, pathsOf, storageWorld } from './storage-rig'

const HOUR = 60 * 60 * 1000
const WEEK = 7 * 24 * HOUR

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../e2e/media/${name}`, import.meta.url)))
const PLACED = fixture('harbour-placed.heic')
const PLAIN = fixture('harbour.heic')

const MEDIA: Media = { kind: 'image', takenAt: 5, width: 64, height: 48, camera: 'Apple iPhone 15' }

const placeIn = async (bytes: Uint8Array) =>
  (await readHeifExif((offset, length) => Promise.resolve(bytes.slice(offset, offset + length)), bytes.length)).place

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Trip, holding a text file, `p`, a photo that says where it was taken, and `q`, one that does not. */
const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  await tripTree(d)
  await addPhoto(d, 'p', PLACED, { mime: 'image/heic', name: 'p.heic', media: { ...MEDIA, place: [12.582, 98.135] } })
  await addPhoto(d, 'q', PLAIN, { mime: 'image/heic', name: 'q.heic', media: MEDIA })
  await d.library.commit([{ e: 'file', id: 'p', g: 'parent', v: 'top' }, { e: 'file', id: 'q', g: 'parent', v: 'top' }])
  const parts = shareParts(w, d)
  const objects = () => w.server.objectUrls(ACCOUNT)
  const file = (id: string) => {
    const node = d.library.view().nodes.get(id)
    return node && isFile(node) ? node : undefined
  }
  const share = (id: string) => d.library.view().shares.get(id)!
  const listed = async (id: string, name: string) => (await manifestOf(w, share(id)))!.files.find(each => each.name === name)!
  /** The copies that links have of their own. */
  const ofLinks = () => [...d.library.view().contents.values()].flatMap(({ id, replicas }) => (originalOf(id) === null ? [] : replicas.map(({ locator }) => locator)))
  return { w, d, parts, objects, file, share, listed, ofLinks }
}

/** `p`, the photo that says where it was taken, in the folder Trip and only on `box`, given no type. */
const addElsewhere = async (d: Device, box: string) => {
  const { replica: { backendId, ...replica }, key } = await d.backends().get(box)!.put(new Blob([PLACED]), { place: { path: 'Trip/p.heic' } })
  await d.library.commit([
    { e: 'content', id: 'c-p', g: 'blob', v: { size: PLACED.length, mime: '', key } },
    { e: 'content', id: 'c-p', g: 'replica', k: backendId, v: replica },
    { e: 'file', id: 'p', g: 'born', v: 1 },
    { e: 'file', id: 'p', g: 'name', v: 'p.heic' },
    { e: 'file', id: 'p', g: 'parent', v: 'top' },
    { e: 'file', id: 'p', g: 'body', v: { contentId: 'c-p', modifiedAt: 1 } },
  ])
}

// Drive reads no facts from a camera's raw file, so only its type says it is a photo, and a file of no known type is still looked at.
test.for([
  ['image/x-adobe-dng', true, true],
  ['video/mp4', true, true],
  ['', false, true],
  ['application/octet-stream', false, true],
  ['application/rdf+xml', false, true],
  ['application/json', false, true],
  ['text/xml', false, true],
  ['application/xml', false, true],
  ['text/plain', false, false],
  ['application/jsonl', false, false],
] as const)('a file of type "%s" is a photo: %s, and its place is looked for: %s', ([mime, photo, looked]) => {
  const content = { id: 'c', size: 1, mime, key: '', replicas: [] }
  expect(isPhoto(content)).toBe(photo)
  expect(mayHavePlace(content)).toBe(looked)
})

/** A second file of the photo `p`, whose bytes stay in use when the first is deleted. */
const TWIN: Draft[] = [
  { e: 'file', id: 'twin', g: 'born', v: 1 },
  { e: 'file', id: 'twin', g: 'name', v: 'twin.heic' },
  { e: 'file', id: 'twin', g: 'parent', v: null },
  { e: 'file', id: 'twin', g: 'body', v: { contentId: 'c-p', modifiedAt: 1 } },
]

/** Holds the first new object on FKN back until `release`. */
const heldPut = (d: Device) => {
  let release = () => {}
  let begin = () => {}
  const open = new Promise<void>(resolve => { release = resolve })
  const begun = new Promise<void>(resolve => { begin = resolve })
  let first = true
  wrapped(d, backend => ({
    put: async (...args) => {
      if (first) {
        first = false
        begin()
        await open
      }
      return backend.put(...args)
    },
  }))
  return { begun, release }
}

const wrapped = (d: Device, change: (backend: Backend) => Partial<Backend>) =>
  d.wraps.set(FKN_BACKEND, (backend: Backend) => ({ ...backend, ...change(backend) }))

describe('a link to a folder or an album', () => {
  test('hands out a copy without the place, says nothing of it, and leaves the photo as it is', async () => {
    const { w, d, parts, share, listed, objects, ofLinks } = await setup()
    const before = objects()
    const progress: number[][] = []
    const id = await createShare(parts, { kind: 'folder', target: 'top' }, (done, total) => progress.push([done, total]))
    const photo = await listed(id, 'p.heic')
    const own = fknOf(d, 'c-p')!
    expect(photo.locator).not.toBe(own.locator)
    expect(photo.media).toEqual(MEDIA)
    const handedOut = (await openAnonymously(w, photo.locator, photo.key))!
    expect(handedOut.length).toBe(PLACED.length)
    expect(await placeIn(PLACED)).toBeDefined()
    expect(await placeIn(handedOut)).toBeUndefined()
    expect((await manifestOf(w, share(id)))!.places).toBeUndefined()
    expect(share(id).exposed.map(([contentId, locator]) => [originalOf(contentId), locator])).toContainEqual(['c-p', photo.locator])
    expect(ofLinks()).toEqual([photo.locator])
    expect(d.library.view().contents.get('c-p')).toMatchObject({ media: { place: [12.582, 98.135] }, replicas: [{ locator: own.locator }] })
    expect(exposure(d.library.view()).has('c-p')).toBe(false)
    expect(progress).toEqual([[1, 2], [2, 2]])
    // The copy, the manifest, and no other new object: a file without a place is shared as it is stored.
    expect(objects().length).toBe(before.length + 2)
    expect((await listed(id, 'q.heic')).locator).toBe(fknOf(d, 'c-q')!.locator)
    expect((await listed(id, 'a.txt')).locator).toBe(fknOf(d, 'c-a')!.locator)
  })

  test('with places hands out the photo as it is and says so', async () => {
    const { w, d, parts, share, listed, objects } = await setup()
    const before = objects()
    const id = await createShare(parts, { kind: 'folder', target: 'top', places: true })
    const photo = await listed(id, 'p.heic')
    expect(photo).toMatchObject({ locator: fknOf(d, 'c-p')!.locator, media: { place: [12.582, 98.135] } })
    expect((await manifestOf(w, share(id)))!.places).toBe(true)
    expect(objects().length).toBe(before.length + 1)
  })

  test('to a photo kept on other storage makes the copy without the place and no other', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(box)
    await tripTree(d, [box])
    await addElsewhere(d, box)
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const photo = (await manifestOf(w, d.library.view().shares.get(id)!))!.files.find(each => each.name === 'p.heic')!
    expect(await placeIn((await openAnonymously(w, photo.locator, photo.key))!)).toBeUndefined()
    expect(fknOf(d, 'c-p')).toBeUndefined()
  })

  test('opens a file that is switched off on FKN', async () => {
    const { w, d, parts, listed } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('off', 'off.txt', 'off', [box], 'top')
    await d.library.commit([{ e: 'content', id: 'c-off', g: 'omit', k: FKN_BACKEND, v: true }])
    const off = await listed(await createShare(parts, { kind: 'folder', target: 'top' }), 'off.txt')
    expect(new TextDecoder().decode((await openAnonymously(w, off.locator, off.key))!)).toBe('off')
  })

  test.for([['the copies are stored', false], ['another link ends', true]] as const)('takes the place out of a photo that joins the folder while %s', async ([, last]) => {
    const { w, d, parts, listed } = await setup()
    await addPhoto(d, 'late', PLACED, { mime: 'image/heic', name: 'late.heic' })
    if (last) await d.library.commit([{ e: 'share', id: await createShare(parts, { kind: 'folder', target: 'sub' }), g: 'ending', v: true }])
    // For the end of the other link its file is stored again, which has three bytes.
    wrapped(d, backend => ({ put: async (...args) => {
      if (!last || args[0].size === 3) await d.library.commit([{ e: 'file', id: 'late', g: 'parent', v: 'top' }])
      return backend.put(...args)
    } }))
    const id = await createShare(parts, { kind: 'folder', target: 'top' })
    const late = await listed(id, 'late.heic')
    expect(late.locator).not.toBe(fknOf(d, 'c-late')!.locator)
    expect(await placeIn((await openAnonymously(w, late.locator, late.key))!)).toBeUndefined()
  })

  test('leaves no copy of a photo that was moved out while the link was made', async () => {
    const { d, parts, objects, share, ofLinks } = await setup()
    const before = objects()
    const held = heldPut(d)
    const making = createShare(parts, { kind: 'folder', target: 'top' })
    await held.begun
    await d.library.commit([{ e: 'file', id: 'p', g: 'parent', v: null }])
    held.release()
    const id = await making
    expect(ofLinks()).toEqual([])
    expect(objects()).toHaveLength(before.length + 1)
    expect(share(id).count).toBe(3)
  })

  // The list takes an upload of its own, so with one left both the second copy and the list have to wait.
  test.for([['the copies', 1, 2], ['the list', 2, 1]] as const)('goes on by itself when the uploads of the hour are used up before %s', async ([, left, waits]) => {
    const { w, d, parts, listed } = await setup()
    await addPhoto(d, 'p2', PLACED, { mime: 'image/heic', name: 'p2.heic' })
    await d.library.commit([{ e: 'file', id: 'p2', g: 'parent', v: 'top' }])
    await w.server.advance(HOUR)
    await w.server.setHourlyCreates(left)
    const paused: number[][] = []
    const sleeps: number[] = []
    const id = await createShare({ ...parts, sleep: async ms => {
      sleeps.push(ms)
      await w.server.advance(HOUR)
    } }, { kind: 'folder', target: 'top' }, (done, total, waiting) => waiting && paused.push([done, total]))
    expect(sleeps).toEqual(Array.from({ length: waits }, () => 5 * 60_000))
    expect(paused).toHaveLength(waits)
    expect(paused.at(-1)).toEqual([3, 3])
    for (const name of ['p.heic', 'p2.heic']) {
      const photo = await listed(id, name)
      expect(await placeIn((await openAnonymously(w, photo.locator, photo.key))!)).toBeUndefined()
    }
  })

  test('leaves nothing behind when it fails after the copy', async () => {
    const { d, parts, objects } = await setup()
    const before = objects()
    let puts = 0
    wrapped(d, backend => ({ put: (...args) => (++puts === 2 ? Promise.reject(platformError('quota', 'Storage quota exceeded')) : backend.put(...args)) }))
    await expect(createShare(parts, { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'quota' })
    expect(objects()).toEqual(before)
    expect(d.library.view().shares.size).toBe(0)
  })

  test('is not made when a photo cannot be read, or has a place that cannot be found', async () => {
    const { d, parts, objects } = await setup()
    const before = objects()
    wrapped(d, () => ({ open: () => Promise.reject(platformError('unavailable', 'Down')) }))
    await expect(createShare(parts, { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'unavailable' })
    // A WebP that says it has 80 MiB of XMP, more than is looked at.
    const head = Buffer.from('RIFF\0\0\0\0WEBPXMP \0\0\0\x05', 'latin1')
    wrapped(d, () => ({
      open: async () => ({
        size: 20 + 80 * 1_048_576,
        read: (start, end) => {
          const bytes = new Uint8Array(end - start)
          if (start === 0) bytes.set(head)
          return new Response(bytes).body!
        },
      }),
    }))
    await expect(shareFile(parts, 'q')).rejects.toThrow('The place could not be removed from "q.heic".')
    d.wraps.clear()
    await d.library.commit([{ e: 'content', id: 'c-q', g: 'media', v: { ...MEDIA, place: [1, 2] } }])
    await expect(createShare(parts, { kind: 'folder', target: 'top' })).rejects.toThrow('The place could not be removed from "q.heic".')
    await expect(shareFile(parts, 'q')).rejects.toThrow('The place could not be removed from "q.heic".')
    expect(objects()).toEqual(before)
    expect(d.library.view().shares.size).toBe(0)
  })

  test('hands out what Google Takeout wrote beside a photo without the place in it', async () => {
    const { w, d, parts, listed } = await setup()
    const beside = '{"title": "p.heic", "photoTakenTime": {}, "geoData": {"latitude": 12.582439, "longitude": 98.134842}}'
    await addPhoto(d, 'j', new TextEncoder().encode(beside), { mime: 'application/json', name: 'p.heic.supplemental-metadata.json' })
    await d.library.commit([{ e: 'file', id: 'j', g: 'parent', v: 'top' }])
    const { locator, key } = await listed(await createShare(parts, { kind: 'folder', target: 'top' }), 'p.heic.supplemental-metadata.json')
    expect(JSON.parse((await textAnonymously(w, locator, key))!)).toEqual({ title: 'p.heic', photoTakenTime: {}, geoData: { latitude: 0, longitude: 0 } })
  })

  /** Six more photos with a place, and what each new object on FKN waits for. */
  const many = async (before: (nth: number) => Promise<void> | void) => {
    const rig = await setup()
    const ids = Array.from({ length: 6 }, (_, index) => `m${index}`)
    for (const id of ids) await addPhoto(rig.d, id, PLACED, { mime: 'image/heic', name: `${id}.heic` })
    await rig.d.library.commit(ids.map((id): Draft => ({ e: 'file', id, g: 'parent', v: 'top' })))
    let puts = 0
    wrapped(rig.d, backend => ({ put: async (...args) => {
      await before(++puts)
      return backend.put(...args)
    } }))
    return { ...rig, puts: () => puts }
  }

  test('stores nothing for whoever signs in on the same tab while it waits', async () => {
    const accounts: Array<string | null> = []
    const { w, d, parts } = await many(() => { accounts.push(d.platform.currentAccount()) })
    await w.server.advance(HOUR)
    await w.server.setHourlyCreates(1)
    const sleep = async () => {
      await d.platform.switchAccount('bob')
      d.library.close()
      await w.server.setHourlyCreates(1_000)
    }
    await expect(createShare({ ...parts, sleep }, { kind: 'folder', target: 'top' })).rejects.toThrow('The library is closed.')
    expect(accounts.length).toBeGreaterThan(1)
    expect(accounts).not.toContain('bob')
  })

  test('waits out a storage that goes away for a few minutes, once photos are stored', async () => {
    let away = 0
    const sleeps: number[] = []
    const paused: boolean[] = []
    const { parts, share } = await many(nth => {
      if (nth > 3 && away < 9) {
        away++
        throw platformError('unavailable', 'Down')
      }
    })
    const id = await createShare({ ...parts, sleep: async ms => { sleeps.push(ms) } }, { kind: 'folder', target: 'top' }, (_done, _total, waiting) => paused.push(!!waiting))
    expect(share(id).count).toBe(10)
    expect(sleeps).toEqual(Array.from({ length: 9 }, () => 30_000))
    expect(paused).not.toContain(true)
  })

  test('lists no copy that another device has replaced while FKN could not be asked', async () => {
    const { w, d, parts, listed } = await setup()
    const away = await w.device()
    let lists = 0
    wrapped(d, backend => ({ put: async (...args) => {
      if (args[0] instanceof Blob && ++lists === 1) {
        await shareFile(shareParts(w, away), 'a')
        await stopSharing(away.parts, 'a')
        d.platform.failNext('files.list', 'unavailable')
      }
      return backend.put(...args)
    } }))
    const { locator, key } = await listed(await createShare({ ...parts, sleep: async () => {} }, { kind: 'folder', target: 'top' }), 'a.txt')
    expect(await textAnonymously(w, locator, key)).toBe('aaa')
  })

  test.for([['at once when nothing is stored yet', 0, 0], ['after some minutes when it stays away', 3, 30]] as const)('fails %s', async ([, kept, tries]) => {
    let slept = 0
    const { parts, objects } = await many(nth => {
      if (nth > kept) throw platformError('unavailable', 'Down')
    })
    const before = objects()
    await expect(createShare({ ...parts, sleep: async () => { slept++ } }, { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(slept).toBe(tries)
    expect(objects()).toEqual(before)
  })

  test('is given up before anything is stored when a file is on a storage that is away, and says which file', async () => {
    const { w, d, parts, objects } = await setup()
    const box = await d.storage.add(dav('Box', true))
    await d.addFile('z', 'z.txt', 'zzz', [box], 'top')
    const before = objects()
    w.storeOf(box).state.fail = 'unavailable'
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
      puts++
      return backend.put(...args)
    } }))
    let slept = 0
    await expect(createShare({ ...parts, sleep: async () => { slept++ } }, { kind: 'folder', target: 'top' }))
      .rejects.toMatchObject({ code: 'unavailable', message: 'The file "z.txt" cannot be read now.' })
    expect([puts, slept]).toEqual([0, 0])
    expect(objects()).toEqual(before)
  })

  // Storage with readable names opens without a request, so that shows only when the photo is looked at.
  test('says which photo is on a storage that is away and has readable names', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', false))
    await tripTree(d)
    await addElsewhere(d, box)
    w.storeOf(box).state.fail = 'unavailable'
    await expect(createShare(shareParts(w, d), { kind: 'folder', target: 'top' }))
      .rejects.toMatchObject({ code: 'unavailable', message: 'The file "p.heic" cannot be read now.' })
  })

  test('takes its copy with it when it ends, and the photo keeps its own copy and key', async () => {
    const { w, d, parts, listed, objects } = await setup()
    const before = objects()
    const id = await createShare(parts, { kind: 'folder', target: 'top' })
    const photo = await listed(id, 'p.heic')
    const own = fknOf(d, 'c-p')
    await endShare(d.parts, id)
    expect(await openAnonymously(w, photo.locator, photo.key)).toBe(null)
    expect(fknOf(d, 'c-p')).toEqual(own)
    expect(objects()).toHaveLength(before.length)
    expect(d.library.view().shares.size).toBe(0)
  })
})

describe('a link to a file', () => {
  const opened = (url: string | null) => {
    const { pathname, hash } = new URL(url!)
    return parseShare(pathname, hash)!
  }

  test('opens a copy without the place, and names nothing of the photo', async () => {
    const { w, d, parts, file } = await setup()
    vi.stubGlobal('location', { origin: 'https://drive.example' })
    const before = fknOf(d, 'c-p')!
    await shareFile(parts, 'p')
    const link = opened(linkOf(d.library.view(), 'p'))
    expect(link.locator).not.toBe(before.locator)
    const bytes = (await openAnonymously(w, link.locator, link.key))!
    expect(bytes.length).toBe(PLACED.length)
    expect(await placeIn(bytes)).toBeUndefined()
    expect(file('p')?.sharedAt).toBe(w.server.time())
    expect(pairOf(d, file('p')!.linkCopy!)).toEqual([link.locator, link.key])
    expect(exposure(d.library.view()).has('c-p')).toBe(false)
    const other = await w.device()
    expect(linkOf(other.library.view(), 'p')).toBe(linkOf(d.library.view(), 'p'))
  })

  test.for([
    ['', true],
    [', also where the settings no longer keep files on FKN', false],
  ] as const)('opens the photo itself with places, or when it has none%s', async ([, onFkn]) => {
    const { d, parts, file, objects } = await setup()
    if (!onFkn) await d.storage.setPrimary(await d.storage.add(dav('Box', true)))
    const before = objects()
    vi.stubGlobal('location', { origin: 'https://drive.example' })
    await shareFile(parts, 'p', { places: true })
    await shareFile(parts, 'q')
    for (const id of ['p', 'q']) {
      expect(opened(linkOf(d.library.view(), id)).locator).toBe(fknOf(d, `c-${id}`)!.locator)
      expect(file(id)?.linkCopy).toBeUndefined()
      expect(exposure(d.library.view()).has(`c-${id}`)).toBe(true)
    }
    expect(objects()).toEqual(before)
  })

  /** Tells of `c-<id>` what its bytes are, and puts another file without a place where its copy on `backendId` is. */
  const writtenOver = async (w: ReturnType<typeof storageWorld>, d: Device, id: string, backendId: string) => {
    const { size, mime, key, replicas } = d.library.view().contents.get(id)!
    await d.library.commit([{ e: 'content', id, g: 'blob', v: { size, mime, key, sha256: await hashFile(new Blob([PLACED])) } }])
    const bytes = new Uint8Array(size)
    bytes.set(PLAIN.subarray(0, size))
    w.storeOf(backendId).objects.set(replicas.find(each => each.backendId === backendId)!.locator, { bytes, modified: 2 })
  }

  // One does so by hand to share it, on storage that other programs can write to.
  test('is not made by the look of a file that another program has put in the place of the photo', async () => {
    const { w, d, parts, file } = await setup()
    const nas = await d.storage.add(dav('Nas', false, true))
    await addPhoto(d, 'r', PLACED, { mime: 'image/heic', name: 'r.heic' })
    await d.pass()
    await writtenOver(w, d, 'c-r', nas)
    let opens = 0
    wrapped(d, backend => ({ open: (...args) => (++opens === 1 ? Promise.reject(platformError('unavailable', 'Down')) : backend.open(...args)) }))
    await expect(shareFile(parts, 'r')).rejects.toThrow('The file "r.heic" cannot be read now.')
    await shareFile(parts, 'r')
    expect(await placeIn((await openAnonymously(w, ...pairOf(d, file('r')!.linkCopy!)!))!)).toBeUndefined()
  })

  // Drive has no hash of a file it found on the person's storage, so nothing tells that it is a newer one by now.
  test('never opens a newer version that another program has saved where Drive found the file', async () => {
    const w = storageWorld()
    const d = await w.device()
    const nas = await d.storage.add(dav('Nas', false))
    const save = (text: string, modified: number) => w.storeOf(nas).objects.set('plan.txt', { bytes: new TextEncoder().encode(text), modified })
    save('The first plan.', 1)
    const crawl = createCrawl({ ...d.parts, files: d.platform.files, status: d.storage.status, now: w.server.time })
    const id = await crawl.adopt(nas, 'plan.txt', 1, FKN_BACKEND)
    crawl.close()
    save('Another plan, and a longer one.', 2)
    let opens = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: (...args) => (++opens === 1 ? Promise.reject(platformError('unavailable', 'Down')) : backend.open(...args)) }))
    await expect(shareFile(shareParts(w, d), id)).rejects.toThrow('The file "plan.txt" cannot be read now.')
    await shareFile(shareParts(w, d), id)
    const node = d.library.view().nodes.get(id) as FileNode
    expect(await textAnonymously(w, ...pairOf(d, linkedOf(node))!)).toBe('The first plan.')
  })

  test('opens a copy without the place when the one that goes to FKN comes from other storage than was looked at', async () => {
    const w = storageWorld()
    const d = await w.device()
    const [one, two] = [await d.storage.add(dav('One', false)), await d.storage.add(dav('Two', false))]
    await d.library.commit(folder('top', 'Trip'))
    await addElsewhere(d, one)
    const { replica: { backendId, ...replica } } = await d.backends().get(two)!.put(new Blob([PLACED]), { place: { path: 'Trip/p.heic' } })
    await d.library.commit([{ e: 'content', id: 'c-p', g: 'replica', k: backendId, v: replica }])
    const first = d.library.view().contents.get('c-p')!.replicas[0]!.backendId
    await writtenOver(w, d, 'c-p', first)
    let opens = 0
    d.wraps.set(first, backend => ({ ...backend, open: (...args) => (++opens > 1 ? Promise.reject(platformError('unavailable', 'Down')) : backend.open(...args)) }))
    await shareFile(shareParts(w, d), 'p')
    const node = d.library.view().nodes.get('p')!
    expect(fknOf(d, 'c-p')).toBeDefined()
    expect(await placeIn((await openAnonymously(w, ...pairOf(d, (node as FileNode).linkCopy!)!))!)).toBeUndefined()
  })

  test('says whether it includes places by what was chosen, also of a photo in which Drive found none', async () => {
    const { d, parts, file, share } = await setup()
    const included = () => ['p', 'q', 'a'].map(id => includesPlaces(d.library.view(), file(id)!))
    for (const places of [false, true]) {
      for (const id of ['p', 'q', 'a']) await shareFile(parts, id, { places })
      expect(included()).toEqual([places, places, false])
      for (const id of ['p', 'q', 'a']) await stopSharing(d.parts, id)
      expect(file('q')?.sharedPlaces).toBeUndefined()
      const link = await createShare(parts, { kind: 'folder', target: 'sub', places })
      expect(includesPlaces(d.library.view(), share(link))).toBe(places)
      await endShare(d.parts, link)
    }
  })

  test('from before there was a choice includes places when it opens a photo that has one', async () => {
    const { w, d, file } = await setup()
    const exposed = ['c-p', 'c-q'].map(id => [id, fknOf(d, id)!.locator] as const)
    const old = { kind: 'album', target: 'a1', name: 'Old', madeAt: 1, count: 1, manifest: { locator: exposed[0]![1], key: pairOf(d, 'c-p')![1] }, pack: null } as const
    await d.library.commit([
      ...['p', 'q'].map((id): Draft => ({ e: 'file', id, g: 'share', v: w.server.time() })),
      ...exposed.map((pair): Draft => ({ e: 'share', id: `s-${pair[0]}`, g: 'info', v: { ...old, exposed: [pair] } })),
    ])
    const view = d.library.view()
    expect(['p', 'q'].map(id => includesPlaces(view, file(id)!))).toEqual([true, false])
    expect(['s-c-p', 's-c-q'].map(id => includesPlaces(view, view.shares.get(id)!))).toEqual([true, false])
  })

  test.for([['with', true], ['without', false]] as const)('made %s places on another device while its copy was stored stays the only one, and stopping it closes that', async ([, places]) => {
    const { w, d, parts, file, objects } = await setup()
    const before = objects()
    const held = heldPut(d)
    const slow = shareFile(parts, 'p')
    await held.begun
    const away = await w.device()
    await shareFile(shareParts(w, away), 'p', { places })
    held.release()
    await slow
    expect(file('p')).toEqual(away.library.view().nodes.get('p'))
    const [locator, key] = pairOf(d, file('p')!.linkCopy ?? 'c-p')!
    expect(objects()).toHaveLength(before.length + (places ? 0 : 1))
    await stopSharing(d.parts, 'p')
    expect(await openAnonymously(w, locator, key)).toBe(null)
    expect(objects()).toHaveLength(before.length)
  })

  test('is made again when the copy it opened is gone', async () => {
    const { w, d, parts, file } = await setup()
    await shareFile(parts, 'p')
    await d.library.commit([{ e: 'content', id: file('p')!.linkCopy!, g: 'dead', v: true }])
    await shareFile(parts, 'p')
    const [locator, key] = pairOf(d, file('p')!.linkCopy!)!
    expect(await openAnonymously(w, locator, key)).not.toBe(null)
  })

  test('is made once, and never for a folder or a missing file', async () => {
    const { w, parts, file, objects } = await setup()
    await shareFile(parts, 'p')
    const [first, stored] = [file('p'), objects()]
    await w.server.advance(1_000)
    await shareFile(parts, 'p')
    expect(file('p')).toEqual(first)
    expect(objects()).toEqual(stored)
    await expect(shareFile(parts, 'top')).rejects.toThrow('Only a file can be shared.')
    await expect(shareFile(parts, 'missing')).rejects.toThrow('Only a file can be shared.')
  })

  test('leaves no copy behind when it cannot be saved', async () => {
    const { d, parts, objects } = await setup()
    const before = objects()
    const library = { ...d.library, commit: () => Promise.reject(platformError('quota', 'Storage quota exceeded')) }
    await expect(shareFile({ ...parts, library }, 'p')).rejects.toMatchObject({ code: 'quota' })
    expect(objects()).toEqual(before)
  })

  test('is stopped by removing its copy, and stays while that fails', async () => {
    const { w, d, parts, file, objects } = await setup()
    const [before, photo] = [objects(), fknOf(d, 'c-p')]
    await shareFile(parts, 'p')
    const [locator, key] = pairOf(d, file('p')!.linkCopy!)!
    wrapped(d, () => ({ remove: () => Promise.reject(platformError('unavailable', 'Down')) }))
    await expect(stopSharing(d.parts, 'p')).rejects.toMatchObject({ code: 'unavailable' })
    expect(file('p')!.sharedAt).not.toBe(null)
    d.wraps.clear()
    await stopSharing(d.parts, 'p')
    expect(await openAnonymously(w, locator, key)).toBe(null)
    expect(file('p')).toMatchObject({ sharedAt: null })
    expect(file('p')?.linkCopy).toBeUndefined()
    expect(d.library.view().contents.size).toBe(4)
    expect(objects()).toEqual(before)
    expect(fknOf(d, 'c-p')).toEqual(photo)
  })
})

describe('the copies of links', () => {
  const all = async () => {
    const rig = await setup()
    await rig.d.library.commit(TWIN)
    const id = await createShare(rig.parts, { kind: 'folder', target: 'top' })
    await shareFile(rig.parts, 'p')
    const inFolder = (await rig.listed(id, 'p.heic')).locator
    const ofFile = pairOf(rig.d, rig.file('p')!.linkCopy!)![0]
    return { ...rig, id, inFolder, ofFile }
  }

  test('stay as they are while their links are live: not collected, not removed, and copied nowhere else', async () => {
    const { w, d, objects, inFolder, ofFile } = await all()
    const box = await d.storage.add(dav('Box', true, true))
    await d.pass()
    const photos = pathsOf(w.storeOf(box))
    expect(photos).toHaveLength(4)
    expect(await collect({ ...d.parts, journal: createMemoryJobStore() }, w.server.time() + WEEK)).toBe(0)
    expect(objects()).toEqual(expect.arrayContaining([inFolder, ofFile]))
    await purge(d.parts, ['a'])
    // A tab that still runs a version without them would remove the ones marked.
    expect([...d.library.view().contents.values()].filter(({ id, omitted }) => originalOf(id) !== null && omitted)).toEqual([])
    await d.pass()
    expect(objects()).toEqual(expect.arrayContaining([inFolder, ofFile]))
  })

  test('go with the file for good, the one in a folder link once no file has the photo', async () => {
    const { d, objects, inFolder, ofFile, ofLinks } = await all()
    await purge(d.parts, ['p'])
    await d.pass()
    expect(objects()).not.toContain(ofFile)
    expect(ofLinks()).toEqual([inFolder])
    await purge(d.parts, ['twin'])
    await d.pass()
    expect(objects()).not.toContain(inFolder)
    expect([...d.library.view().contents.keys()].sort()).toEqual(['c-a', 'c-b', 'c-q'])
  })

  test('go though another copy of the photo is on a storage that is away', async () => {
    const { w, d, objects, inFolder, ofFile } = await all()
    const box = await d.storage.add(dav('Box', true, true))
    await d.pass()
    w.storeOf(box).state.fail = 'unavailable'
    await purge(d.parts, ['p', 'twin'])
    await d.pass()
    expect(d.library.view().contents.has('c-p')).toBe(true)
    expect(objects()).not.toContain(inFolder)
    expect(objects()).not.toContain(ofFile)
  })

  test('go when the photo was deleted on a device that had not heard of the link', async () => {
    const { w, d, parts, objects, listed } = await setup()
    const away = await w.device()
    const { locator } = await listed(await createShare(parts, { kind: 'folder', target: 'top' }), 'p.heic')
    expect(away.library.view().shares.size).toBe(0)
    await purge(away.parts, ['p'])
    await away.library.sync()
    await d.library.sync()
    await d.pass()
    expect(objects()).not.toContain(locator)
    expect([...d.library.view().contents.keys()].some(id => originalOf(id) !== null)).toBe(false)
  })

  test('go when the tab that ended their link was closed half way', async () => {
    const { d, id, objects, inFolder, ofFile } = await all()
    await d.library.commit([{ e: 'share', id, g: 'ending', v: true }])
    await d.pass()
    expect(objects()).not.toContain(inFolder)
    expect(objects()).toContain(ofFile)
  })

  test('are each of one link, so ending that leaves the photo in the other', async () => {
    const { w, d, parts, listed } = await setup()
    await d.library.commit([
      { e: 'album', id: 'al', g: 'info', v: { name: 'Best', createdAt: 1 } },
      { e: 'album', id: 'al', g: 'item', k: 'p', v: 1 },
    ])
    const folder = await createShare(parts, { kind: 'folder', target: 'top' })
    const album = await createShare(parts, { kind: 'album', target: 'al' })
    const photo = await listed(album, 'p.heic')
    await endShare(d.parts, folder)
    await d.pass()
    expect(await openAnonymously(w, photo.locator, photo.key)).not.toBe(null)
  })
})

describe('the link of a file that is deleted for good', () => {
  test('opens nothing any more, though another file has the same bytes', async () => {
    const { w, d, parts } = await setup()
    await d.library.commit(TWIN)
    await shareFile(parts, 'p', { places: true })
    const [locator, key] = pairOf(d, 'c-p')!
    await purge(d.parts, ['p'])
    await resumeEnding(d.parts)
    expect(await openAnonymously(w, locator, key)).toBe(null)
    expect(d.library.view().shares.size).toBe(0)
    const [again, fresh] = pairOf(d, 'c-p')!
    expect(await openAnonymously(w, again, fresh)).toEqual(PLACED)
  })

  test.for([
    ['there was none', null, true],
    ['it opened a copy without the place', {}, true],
    ['no other file has the bytes it opened', { places: true }, false],
  ] as const)('needs no ending when %s', async ([, choice, twin]) => {
    const { d, parts } = await setup()
    if (twin) await d.library.commit(TWIN)
    if (choice) await shareFile(parts, 'p', choice)
    await purge(d.parts, ['p'])
    expect(d.library.view().shares.size).toBe(0)
  })

  test('is left to another live link that opens the same bytes', async () => {
    const { w, d, parts, objects } = await setup()
    await d.library.commit(TWIN)
    await shareFile(parts, 'p', { places: true })
    await shareFile(parts, 'twin', { places: true })
    const before = objects()
    await purge(d.parts, ['p'])
    await resumeEnding(d.parts)
    expect(objects()).toEqual(before)
    expect(d.library.view().shares.size).toBe(0)
    expect(await openAnonymously(w, ...pairOf(d, 'c-p')!)).toEqual(PLACED)
  })
})
