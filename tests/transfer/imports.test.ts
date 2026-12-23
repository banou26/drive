// An import downloads what it stores, thousands of files at a time, so every rule here saves a download, the tab's memory
// or a photo that would be lost.
import type { Uploads } from '../../src/transfer/uploads'

import { createHash } from 'node:crypto'

import { describe, expect, test } from 'vite-plus/test'

import { sealedSize } from '../../src/backends/fkn'
import { pathOf } from '../../src/domain/tree'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createPackWriter } from '../../src/transfer/packs'
import { purge } from '../../src/transfer/purge'
import { createUploads } from '../../src/transfer/uploads'
import { folder } from '../library/helpers'
import { fakeMedia, PICTURE } from '../media/fake'
import { atRest, file, named, nobody, phases, picked, rig, until } from './helpers'
import { album, bytesOf, photo, photos, service } from './import-rig'
import { dav, storageWorld } from './storage-rig'

type Setup = Awaited<ReturnType<typeof rig>>

const PAUSE_MS = 300_000

const done = (uploads: Uploads) => until(uploads, () => phases(uploads).every(phase => phase === 'done'))

/** The names of the jobs in a phase. */
const those = (uploads: Uploads, phase: string) => uploads.view().jobs.filter(job => job.phase === phase).map(job => job.name)

const fileOf = (setup: Setup, name: string, index = 0) => {
  const node = named(setup.library, name)[index]
  if (!node || !isFile(node)) throw new Error(`No file ${name}.`)
  return node
}

const contentOf = (setup: Setup, name: string) => setup.library.view().contents.get(fileOf(setup, name).contentId)

const itemsOf = (setup: Setup, id: string) => [...setup.library.view().albums.get(id)?.items.keys() ?? []]

const folders = (setup: Setup, name: string) => pathOf(setup.library.view(), fileOf(setup, name).id).slice(0, -1).map(node => node.name)

const pauseTimers = (setup: Setup) => setup.timers.filter(timer => timer.live && timer.ms === PAUSE_MS).length

/** A photo already in Photos: the bytes behind `key`, uploaded from this device. */
const inPhotos = async (setup: Setup, keys: string[], path = ['Photos']) => {
  const uploads = setup.start()
  await uploads.add(await Promise.all(keys.map(async key =>
    ({ file: new File([await bytesOf(key).arrayBuffer()], `${key}.png`, { type: 'image/png', lastModified: 1 }), path }))), null)
  await done(uploads)
}

const gate = () => {
  let open = () => {}
  const opened = new Promise<void>(resolve => {
    open = resolve
  })
  return { opened, open }
}

describe('an import', () => {
  test('is fetched and stored with its real size and type, its star and its album', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a', { size: 5, starred: true, album: 'trip' }), photo('b')], null)
    await done(uploads)
    expect(from.keys()).toEqual(['a', 'b'])
    expect(folders(setup, 'a.png')).toEqual(['Photos'])
    expect(contentOf(setup, 'a.png')).toMatchObject({
      size: bytesOf('a').size,
      mime: 'image/png',
      sha256: createHash('sha256').update(new Uint8Array(await bytesOf('a').arrayBuffer())).digest('hex'),
      media: { kind: 'image', takenAt: 1_700_000_000_000, width: 640, height: 480 },
    })
    expect([fileOf(setup, 'a.png').starred, fileOf(setup, 'b.png').starred]).toEqual([true, false])
    expect(itemsOf(setup, 'trip')).toEqual([fileOf(setup, 'a.png').id])
    expect(uploads.view().jobs.map(job => job.duplicate)).toEqual([undefined, undefined])
    expect(await setup.journal.all()).toEqual([])
    expect(named(await setup.look(), 'a.png')).toHaveLength(1)
  })

  // A pack for every few of them would make thousands of an import, and each is a request to show the photos again.
  test('the small pictures of all photos are stored together, also when they take longer to make than the photos to fetch', async () => {
    const setup = await rig()
    const media = fakeMedia({
      thumb: async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
        return { bytes: PICTURE.slice(), width: 4, height: 3, tint: '#102030' }
      },
    })
    const packs = createPackWriter({ parts: { library: setup.library, backends: () => setup.backends }, schedule: () => () => {} })
    const uploads = setup.start({ remote: service(bytesOf).remote, media, packs })
    await uploads.add(photos(20), null)
    await done(uploads)
    const packsOf = () => uploads.view().jobs.map(job => contentOf(setup, job.name)?.thumbs?.grid.pack)
    await expect.poll(packsOf).not.toContain(undefined)
    expect(new Set(packsOf()).size).toBe(1)
  })

  test('its fetch fills the first half of the bar and its upload the second', async () => {
    const setup = await rig()
    const from = service()
    const storing = gate()
    let stored: ((loaded: number) => void) | undefined
    setup.backends.set(FKN_BACKEND, {
      ...setup.put.backend,
      put: (_data, options) => {
        stored = options?.onProgress
        storing.open()
        return new Promise(() => {})
      },
    })
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a', { size: 100 })], null)
    const { onProgress, give } = await from.ask(0)
    const bar = () => {
      setup.fire(100)
      const [job] = uploads.view().jobs
      return [job?.loaded, job?.size]
    }
    onProgress(40)
    expect(bar()).toEqual([20, 100])
    onProgress(900)
    expect(bar()).toEqual([50, 100])
    give(new Blob([new Uint8Array(200)]))
    await storing.opened
    expect(bar()).toEqual([100, 200])
    stored?.(50)
    expect(bar()).toEqual([125, 200])
    stored?.(200)
    expect(bar()).toEqual([200, 200])
  })

  test('an upload that fails is tried again with the bytes that are here, and pauses nothing', async () => {
    const setup = await rig({ failures: 2 })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    await done(uploads)
    expect(setup.put.calls()).toBe(3)
    expect(from.keys()).toEqual(['a'])
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ attempts: 2 }] })
  })

  test('once it has failed a retry fetches it again', async () => {
    const setup = await rig({ failures: 3, code: 'invalid' })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect(from.keys()).toEqual(['a'])
    uploads.retry(uploads.view().jobs[0]!.id)
    await done(uploads)
    expect(from.keys()).toEqual(['a', 'a'])
  })

  test('one that failed over bytes that were just being deleted leaves no second file when it is asked for again', async () => {
    const first = await rig()
    await inPhotos(first, ['a'])
    const { id, contentId } = fileOf(first, 'a.png')
    await first.library.commit([{ e: 'file', id, g: 'name', v: 'copy.png' }])
    let deleting = false
    const second = await rig({ shared: first, tabId: 'tab-b', failures: 3, code: 'invalid', files: files => ({ ...files, write: async (path, data) => {
      if (path.startsWith('v2/log/') && !deleting) {
        deleting = true
        await purge({ library: first.library, backends: () => first.backends }, [id])
        await first.library.commit([{ e: 'content', id: contentId, g: 'dead', v: true }])
      }
      return files.write(path, data)
    } }) })
    const uploads = second.start({ remote: service(bytesOf).remote })
    await uploads.add([photo('a')], null)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect([deleting, named(second.library, 'a.png').length]).toEqual([true, 1])
    await uploads.add([photo('a')], null)
    await done(uploads)
    expect(named(second.library, 'a.png')).toHaveLength(1)
    expect(contentOf(second, 'a.png')?.replicas).toHaveLength(1)
  })

  test('an album and a folder deleted on the way leave the file at the root, with nothing written to the album', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const commits: string[][] = []
    const from = service()
    const uploads = setup.start({
      remote: from.remote,
      library: {
        ...setup.library,
        commit: drafts => {
          commits.push(drafts.map(draft => draft.e))
          return setup.library.commit(drafts)
        },
      },
    })
    await uploads.add([photo('a', { album: 'trip' })], null)
    const { give } = await from.ask(0)
    const parent = uploads.view().jobs[0]!.parentId!
    await setup.library.commit([{ e: 'folder', id: parent, g: 'dead', v: true }, { e: 'album', id: 'trip', g: 'dead', v: true }])
    give(bytesOf('a'))
    await done(uploads)
    expect(folders(setup, 'a.png')).toEqual([])
    expect(commits.at(-1)).not.toContain('album')
  })
})

describe('which is fetched next', () => {
  test('a file from this device never waits behind an import', async () => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(50), null)
    await from.ask(2)
    await uploads.add(picked([file('notes.txt')]), null)
    expect(those(uploads, 'uploading')).toEqual(['p0.png', 'p1.png', 'p2.png'])
    const release = setup.platform.hold('objects.put')
    ;(await from.ask(1)).refuse()
    await until(uploads, () => those(uploads, 'uploading').includes('notes.txt'))
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    release()
    await until(uploads, () => those(uploads, 'done').includes('notes.txt'))
  })

  test('nor behind one with no room left for it, which lets smaller photos pass and pauses imports alone', async () => {
    const setup = await rig({ failures: 1 })
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 5_000_000 })
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([...picked([file('refused-once.txt')]), photo('big', { size: 5_000_000 }), photo('a')], null)
    ;(await from.ask(0)).give(bytesOf('a'))
    await until(uploads, () => those(uploads, 'done').includes('a.png'))
    expect(uploads.view().pause).toBe('quota')
    await uploads.add(picked([file('later.txt')]), null)
    await until(uploads, () => those(uploads, 'done').length === 3)
    expect(uploads.view().pause).toBe('quota')
    expect(those(uploads, 'queued')).toEqual(['big.png'])
    expect(from.keys()).toEqual(['a'])
  })

  test('nor behind one that FKN storage refused for lack of room, which keeps its bytes until it is resumed', async () => {
    const setup = await rig({ failures: 1, code: 'quota' })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(1), null)
    await until(uploads, () => uploads.view().pause === 'quota')
    await uploads.add(picked([file('later.txt')]), null)
    await until(uploads, () => those(uploads, 'done').includes('later.txt'))
    expect(uploads.view()).toMatchObject({ pause: 'quota', jobs: [{ phase: 'queued', attempts: 0 }, {}] })
    uploads.resume()
    await done(uploads)
    expect(from.keys()).toEqual(['p0'])
  })

  test('nor behind one whose bytes are here but that has no room left when a pause ends', async () => {
    const setup = await rig({ failures: 1, code: 'rate' })
    const uploads = setup.start({ remote: service(bytesOf).remote })
    await uploads.add(photos(1), null)
    await until(uploads, () => uploads.view().pause === 'rate')
    await uploads.add(picked([file('b.txt')]), null)
    expect(phases(uploads)).toEqual(['queued', 'queued'])
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(5) + 4 * 1_048_576 })
    setup.fire(PAUSE_MS)
    expect(uploads.view()).toMatchObject({ pause: 'quota', jobs: [{ phase: 'queued' }, { name: 'b.txt', phase: 'uploading' }] })
  })

  test('nor does one whose bytes are here but that has no room left hold back a photo that has', async () => {
    const setup = await rig({ failures: 1, code: 'quota' })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    await until(uploads, () => uploads.view().pause === 'quota')
    await uploads.add([photo('b', { size: 5 })], null)
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(5) + 4 * 1_048_576 })
    uploads.resume()
    await until(uploads, () => those(uploads, 'done').includes('b.png'))
    expect(uploads.view()).toMatchObject({ pause: 'quota', jobs: [{ phase: 'queued' }, {}] })
    expect(from.keys()).toEqual(['a', 'b'])
  })

  test('one with no room left pauses nothing while another only waits for a photo on its way', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 5_000_000 })
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a'), photo('a', { album: 'trip' }), photo('big', { size: 5_000_000 })], null)
    expect(uploads.view().pause).toBe(null)
    ;(await from.ask(0)).give(bytesOf('a'))
    await until(uploads, () => uploads.view().pause === 'quota')
    expect(phases(uploads)).toEqual(['done', 'done', 'queued'])
    expect(itemsOf(setup, 'trip')).toHaveLength(1)
  })

  test('one with no room left that is cancelled lets those go on that were added since', async () => {
    const setup = await rig()
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 5_000_000 })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('big', { size: 5_000_000 })], null)
    await uploads.add([photo('a')], null)
    expect([uploads.view().pause, from.keys()]).toEqual(['quota', []])
    uploads.cancel(uploads.view().jobs[0]!.id)
    await until(uploads, () => phases(uploads)[1] === 'done')
    expect(uploads.view().pause).toBe(null)
  })

  test('one still on its way here keeps its room, though the room was read again meanwhile', async () => {
    const setup = await rig()
    const room = () => ({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(5_000_000) + 4 * 1_048_576 })
    setup.setQuota(room())
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('big', { size: 5_000_000 })], null)
    setup.setQuota(room())
    await uploads.add([photo('more', { size: 5_000_000 })], null)
    expect([uploads.view().pause, from.keys()]).toEqual(['quota', ['big']])
  })

  test('one under way that is cancelled leaves its room to those that wait', async () => {
    const setup = await rig()
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: sealedSize(5_000_000) + 4 * 1_048_576 })
    const from = service(key => (key === 'a' ? bytesOf(key) : undefined))
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('big', { size: 5_000_000 }), photo('a')], null)
    expect([uploads.view().pause, from.keys()]).toEqual(['quota', ['big']])
    uploads.cancel(uploads.view().jobs[0]!.id)
    await until(uploads, () => phases(uploads)[1] === 'done')
  })

  test.for([
    ['the same photo', photo('a', { name: 'renamed.png' })],
    ['one of the same name, even listed with another size,', photo('b', { name: 'a.png', size: 5 })],
  ] as const)('%s waits while the first is on its way or being saved', async ([, second]) => {
    const setup = await rig()
    const hashing = gate()
    const media = fakeMedia()
    const from = service()
    const uploads = setup.start({
      remote: from.remote,
      media: fakeMedia({ hash: (...args) => hashing.opened.then(() => media.hash(...args)) }),
    })
    await uploads.add([photo('a'), second, photo('cc')], null)
    const first = await from.ask(0)
    await from.ask(1)
    expect(from.keys()).toEqual(['a', 'cc'])
    first.give(bytesOf('a'))
    await until(uploads, () => phases(uploads)[0] === 'stored')
    await setup.put.settled()
    expect(phases(uploads)).toEqual(['stored', 'queued', 'uploading'])
    expect(from.keys()).toEqual(['a', 'cc'])
    hashing.open()
    await until(uploads, () => phases(uploads)[0] === 'done')
    await until(uploads, () => phases(uploads)[1] !== 'queued')
  })

  test('a second job of a photo ends without a fetch once the first is saved, its picture not waited for, and joins its album', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const from = service(bytesOf)
    const uploads = setup.start({
      remote: from.remote,
      media: fakeMedia({ thumb: () => new Promise(() => {}) }),
      packs: { add: () => {}, flush: async () => {}, close: () => {} },
    })
    await uploads.add([photo('a'), photo('a', { album: 'trip' })], null)
    await done(uploads)
    expect(from.keys()).toEqual(['a'])
    expect(uploads.view().jobs.map(job => job.duplicate)).toEqual([undefined, true])
    expect(itemsOf(setup, 'trip')).toEqual([fileOf(setup, 'a.png').id])
    expect(named(setup.library, 'a.png')).toHaveLength(1)
  })

  test('one over 100 MB goes at a time, its upload included, with the others beside it', async () => {
    const setup = await rig()
    const release = setup.platform.hold('objects.put')
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    const large = { size: 100_000_001 }
    await uploads.add([photo('v1', large), photo('v2', large), photo('v3', { size: 100_000_000 }), photo('a'), photo('b')], null)
    await from.ask(2)
    expect(from.keys()).toEqual(['v1', 'v3', 'a'])
    ;(await from.ask(0)).give(Object.defineProperty(bytesOf('v1'), 'size', { value: large.size }))
    await until(uploads, () => uploads.view().jobs[0]!.mime === 'image/png')
    ;(await from.ask(2)).refuse('not-found')
    expect((await from.ask(3)).key).toBe('a')
    expect(those(uploads, 'queued')).toEqual(['v2.png', 'b.png'])
    uploads.cancel(uploads.view().jobs[0]!.id)
    release()
    expect((await from.ask(4)).key).toBe('v2')
  })

  test.for(['image', 'video'] as const)('no more than six files are held, the pictures being made of them included: %s', async kind => {
    const setup = await rig()
    const pictures: Array<() => void> = []
    const picture = () => new Promise<void>(resolve => pictures.push(resolve))
    const from = service(bytesOf)
    const uploads = setup.start({
      remote: from.remote,
      media: fakeMedia({
        describe: async () => ({ kind, takenAt: 1, width: 0, height: 0 }),
        thumb: () => picture().then(() => null),
      }),
      packs: { add: () => {}, flush: async () => {}, close: () => {} },
      videos: { make: picture, close: () => {} },
    })
    await uploads.add(photos(9), null)
    await until(uploads, () => those(uploads, 'done').length === 6)
    await uploads.add(picked([file('notes.txt')]), null)
    await until(uploads, () => those(uploads, 'done').includes('notes.txt'))
    expect(from.keys()).toHaveLength(6)
    pictures[0]!()
    expect((await from.ask(6)).key).toBe('p6')
    await until(uploads, () => those(uploads, 'done').length === 8)
    expect(from.keys()).toHaveLength(7)
  })

  test('files that FKN storage refused for lack of room are not held, so one that fits is still fetched', async () => {
    const setup = await rig({ failures: 6, code: 'quota' })
    const sizes: Record<string, number> = { v0: 3_000, v1: 3_000, v2: 3_000, p0: 900, p1: 900, p2: 900, a: 5 }
    const from = service(key => new Blob([new Uint8Array(sizes[key]!)]))
    const uploads = setup.start({ remote: from.remote })
    const refused = (count: number) =>
      until(uploads, () => uploads.view().pause === 'quota' && from.keys().length === count && !phases(uploads).includes('uploading'))
    const resumeWith = (...fits: number[]) => {
      setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: fits.reduce((sum, size) => sum + sealedSize(size), 4 * 1_048_576) })
      uploads.resume()
    }
    await uploads.add(Object.entries(sizes).map(([key, size]) => photo(key, { size })), null)
    await refused(3)
    resumeWith(900, 900, 900)
    await refused(6)
    resumeWith(5)
    await until(uploads, () => phases(uploads)[6] === 'done')
    expect(uploads.view().pause).toBe('quota')
  })

  test('files waiting to be saved are held too', async () => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(9), null)
    const release = setup.platform.hold('files.write')
    for (let index = 0; index < 6; index++) {
      const { key, give } = await from.ask(index)
      give(bytesOf(key))
    }
    await until(uploads, () => those(uploads, 'stored').length === 6)
    await uploads.add(picked([file('notes.txt')]), null)
    await until(uploads, () => those(uploads, 'stored').length === 7)
    expect(from.keys()).toHaveLength(6)
    uploads.cancel(uploads.view().jobs[0]!.id)
    expect((await from.ask(6)).key).toBe('p6')
    release()
    expect((await from.ask(7)).key).toBe('p7')
  })

  test.for([['while it is fetched', false], ['as its file arrives', true]] as const)('one cancelled %s stops there, and the next one goes', async ([, arrives]) => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(4), null)
    const { give, signal } = await from.ask(1)
    if (arrives) give(bytesOf('p1'))
    uploads.cancel(uploads.view().jobs[1]!.id)
    expect(signal.aborted).toBe(true)
    expect((await from.ask(3)).key).toBe('p3')
    expect(phases(uploads)).toEqual(['uploading', 'cancelled', 'uploading', 'uploading'])
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{}, { attempts: 0, error: null }, {}, {}] })
  })

  test.for([
    ['that fail', [], 'failed'],
    ['that turn out to be stored already', Array.from({ length: 8 }, (_, index) => `p${index}`), 'done'],
  ] as const)('files %s are not held', async ([, stored, phase]) => {
    const setup = await rig()
    await inPhotos(setup, [...stored])
    const from = service(key => (phase === 'done' || key === 'last' ? bytesOf(key) : 'not-found'))
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([...photos(8).map(each => ({ ...each, size: 5 })), photo('last')], null)
    await until(uploads, () => phases(uploads)[8] === 'done')
    expect(phases(uploads).slice(0, 8)).toEqual(Array(8).fill(phase))
  })
})

describe('an album given to photos on their way', () => {
  test('is taken by those that wait or are fetched, and is journaled, but not by one of another album or being saved', async () => {
    const setup = await rig()
    await setup.library.commit([...album('trip'), ...album('home')])
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a'), photo('b'), photo('c', { album: 'home' }), photo('d'), photo('e', { album: 'trip' })], null)
    const release = setup.platform.hold('files.write')
    ;(await from.ask(0)).give(bytesOf('a'))
    await until(uploads, () => phases(uploads)[0] === 'stored')
    expect(uploads.join(new Set(['a', 'b', 'c', 'd', 'e', 'f']), 'trip')).toEqual(new Set(['b', 'd', 'e']))
    const albums = [undefined, 'trip', 'home', 'trip', 'trip']
    expect(uploads.view().jobs.map(job => job.album)).toEqual(albums)
    expect((await setup.journal.all()).map(({ job }) => job.album)).toEqual(albums)
    release()
  })

  test('is not taken by one being saved over bytes stored already', async () => {
    const setup = await rig()
    await setup.library.commit([...album('trip'), ...folder('photos', 'Photos')])
    await inPhotos(setup, ['a'], ['Phone'])
    const uploads = setup.start({ remote: service(bytesOf).remote })
    const release = setup.platform.hold('files.write')
    await uploads.add([photo('a', { size: 5 })], null)
    await expect.poll(() => named(setup.library, 'a.png').length).toBe(2)
    expect([phases(uploads), uploads.join(new Set(['a']), 'trip')]).toEqual([['uploading'], new Set()])
    const look = setup.platform.hold('files.list')
    release()
    await expect.poll(() => setup.library.pending()).toBe(false)
    expect([phases(uploads), uploads.join(new Set(['a']), 'trip')]).toEqual([['uploading'], new Set()])
    look()
  })

  test('reaches a file whose bytes are being compared with what is stored', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    await inPhotos(setup, ['a'], ['Phone'])
    const [asked, answered] = [gate(), gate()]
    const media = fakeMedia()
    const uploads = setup.start({
      remote: service(bytesOf).remote,
      media: fakeMedia({
        hash: (...args) => {
          asked.open()
          return answered.opened.then(() => media.hash(...args))
        },
      }),
    })
    await uploads.add([photo('a')], null)
    await asked.opened
    expect(uploads.join(new Set(['a']), 'trip')).toEqual(new Set(['a']))
    answered.open()
    await done(uploads)
    expect(itemsOf(setup, 'trip')).toEqual([uploads.view().jobs[0]!.nodeId])
  })
})

describe('a photo already in Photos', () => {
  test.for([['there', false], ['in the trash', true]] as const)('%s: nothing is fetched, and its file joins the album with no star', async ([, trashed]) => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    await inPhotos(setup, ['a'], ['Photos', '2024'])
    const { id } = fileOf(setup, 'a.png')
    if (trashed) await setup.library.commit([{ e: 'file', id, g: 'trash', v: 1 }])
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a', { starred: true, album: 'trip' })], null)
    await done(uploads)
    expect(from.keys()).toEqual([])
    expect(uploads.view().jobs[0]).toMatchObject({ duplicate: true, loaded: bytesOf('a').size })
    expect(itemsOf(setup, 'trip')).toEqual([id])
    expect(named(setup.library, 'a.png')).toHaveLength(1)
    expect(fileOf(setup, 'a.png').starred).toBe(false)
  })

  test('it needs no room, unlike the one after it', async () => {
    const setup = await rig()
    await inPhotos(setup, ['a'])
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote, quota: () => ({ usedBytes: 0, limitBytes: 0, remaining: 0 }) })
    await uploads.add([photo('a')], null)
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ phase: 'done', duplicate: true }] })
    await uploads.add([photo('b')], null)
    expect(uploads.view()).toMatchObject({ pause: 'quota', jobs: [{}, { phase: 'queued' }] })
    expect(from.keys()).toEqual([])
  })

  test('elsewhere in Drive it gets a file in Photos over the same bytes, with its star and album', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    await inPhotos(setup, ['a'], ['Phone'])
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a', { starred: true, album: 'trip' })], null)
    await done(uploads)
    expect([from.keys(), setup.put.calls()]).toEqual([['a'], 1])
    const made = named(setup.library, 'a.png').find(node => node.id === uploads.view().jobs[0]!.nodeId)
    expect(made).toMatchObject({ starred: true, contentId: fileOf(setup, 'a.png').contentId })
    expect(itemsOf(setup, 'trip')).toEqual([made!.id])
    expect(uploads.view().jobs[0]!.duplicate).toBeUndefined()
  })

  test.for([[['Photos']], [['Photos', '2024']]])('listed with another size it is found by its bytes, and its file joins the album with no star: in %s', async ([path]) => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    await inPhotos(setup, ['a'], path)
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a', { size: 5, starred: true, album: 'trip' })], null)
    await done(uploads)
    expect([from.keys(), setup.put.calls()]).toEqual([['a'], 1])
    expect(uploads.view().jobs[0]).toMatchObject({ duplicate: true })
    expect(named(setup.library, 'a.png')).toHaveLength(1)
    expect(fileOf(setup, 'a.png').starred).toBe(false)
    expect(itemsOf(setup, 'trip')).toEqual([fileOf(setup, 'a.png').id])
  })

  // The page offers it, as nothing there tells that it is the one in the trash.
  test('in the trash and listed with another size it gets a new file over the same bytes', async () => {
    const setup = await rig()
    await inPhotos(setup, ['a'])
    const { id, contentId } = fileOf(setup, 'a.png')
    await setup.library.commit([{ e: 'file', id, g: 'trash', v: 1 }])
    const uploads = setup.start({ remote: service(bytesOf).remote })
    await uploads.add([photo('a', { size: 5 })], null)
    await done(uploads)
    expect(setup.put.calls()).toBe(1)
    expect(named(setup.library, 'a.png').filter(node => node.trashedAt === null)).toMatchObject([{ id: uploads.view().jobs[0]!.nodeId, contentId }])
  })

  test('all of them before the next one to fetch end in one change and one commit, and leave the journal once that is stored', async () => {
    const setup = await rig()
    await setup.library.commit(album('trip'))
    const keys = Array.from({ length: 30 }, (_, index) => `q${index}`)
    await inPhotos(setup, keys)
    const from = service()
    const removed = gate()
    let commits = 0
    const uploads = setup.start({
      remote: from.remote,
      journal: {
        ...setup.journal,
        remove: async ids => {
          await setup.journal.remove(ids)
          if (ids.length > 0) removed.open()
        },
      },
      library: {
        ...setup.library,
        commit: drafts => {
          commits++
          return setup.library.commit(drafts)
        },
      },
    })
    const seen: number[] = []
    uploads.subscribe(() => seen.push(those(uploads, 'done').length))
    const release = setup.platform.hold('files.write')
    await uploads.add([...keys.map(key => photo(key, { album: 'trip' })), photo('new')], null)
    expect(from.keys()).toEqual(['new'])
    expect(seen).toEqual([0, 30, 30])
    expect(commits).toBe(1)
    expect(itemsOf(setup, 'trip')).toHaveLength(30)
    expect(await setup.journal.all()).toHaveLength(31)
    release()
    await removed.opened
    expect((await setup.journal.all()).map(({ job }) => job.name)).toEqual(['new.png'])
  })
})

describe('the journal of imports', () => {
  const journaled = async (setup: Setup) => (await setup.journal.all()).map(({ job }) => job.name).sort()

  test('holds them once the folder made for them is stored, a second add too, while a file from this device does not wait', async () => {
    const setup = await rig()
    const release = setup.platform.hold('files.write')
    const uploads = setup.start({ remote: service().remote })
    const adding = [uploads.add([photo('a')], null), uploads.add([photo('b')], null)]
    await uploads.add(picked([file('notes.txt')]), null)
    await until(uploads, () => phases(uploads)[0] === 'stored')
    expect(await journaled(setup)).toEqual(['notes.txt'])
    release()
    await Promise.all(adding)
    expect(await journaled(setup)).toEqual(expect.arrayContaining(['a.png', 'b.png']))
  })

  test('holds none of them when the session closes before that folder is stored', async () => {
    const setup = await rig()
    const uploads = setup.start({ remote: service().remote })
    const adding = uploads.add([photo('a')], null)
    uploads.close()
    setup.library.close()
    await adding
    expect(await journaled(setup)).toEqual([])
  })
})

describe('a service that does not answer', () => {
  test('busy counts the attempt and pauses fetching for 5 minutes, while files from this device go on', async () => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(5), null)
    ;(await from.ask(0)).refuse('busy')
    await until(uploads, () => uploads.view().pause === 'busy')
    expect(uploads.view().jobs[0]).toMatchObject({ phase: 'queued', attempts: 1 })
    await uploads.add(picked([file('notes.txt')]), null)
    await until(uploads, () => those(uploads, 'done').includes('notes.txt'))
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    expect(pauseTimers(setup)).toBe(1)
    setup.fire(PAUSE_MS)
    expect(uploads.view().pause).toBe(null)
    expect((await from.ask(3)).key).toBe('p0')
  })

  test('one that is busy three times leaves the photo failed as unavailable, and the next one goes on', async () => {
    const setup = await rig()
    const from = service(key => (key === 'p0' ? 'busy' : bytesOf(key)))
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(1), null)
    for (const attempts of [1, 2, 2]) {
      await until(uploads, () => uploads.view().pause === 'busy')
      expect(uploads.view().jobs[0]!.attempts).toBe(attempts)
      if (phases(uploads)[0] === 'failed') await uploads.add([photo('b')], null)
      setup.fire(PAUSE_MS)
    }
    expect(uploads.view().jobs[0]).toMatchObject({ phase: 'failed', error: 'unavailable' })
    await until(uploads, () => phases(uploads)[1] === 'done')
    expect(from.keys()).toEqual(['p0', 'p0', 'p0', 'b'])
  })

  test.for(['signed-out', 'storage'] as const)('%s counts no attempt and pauses fetching until it is resumed', async code => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(4), null)
    ;(await from.ask(1)).refuse(code)
    await until(uploads, () => uploads.view().pause === code)
    expect(uploads.view().jobs[1]).toMatchObject({ phase: 'queued', attempts: 0 })
    await uploads.add(picked([file('notes.txt')]), null)
    await until(uploads, () => those(uploads, 'done').includes('notes.txt'))
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    expect(pauseTimers(setup)).toBe(0)
    uploads.resume()
    expect(uploads.view().pause).toBe(null)
    expect((await from.ask(3)).key).toBe('p1')
  })

  test.for([['not-found', 'not-found'], [undefined, 'unavailable']] as const)('any other refusal (%s) is one failed attempt of three, and pauses nothing', async ([code, error]) => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    for (const index of [0, 1, 2]) (await from.ask(index)).refuse(code)
    await until(uploads, () => phases(uploads)[0] === 'failed')
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ attempts: 2, error }] })
    expect(from.keys()).toEqual(['a', 'a', 'a'])
  })

  test.for(['busy', 'signed-out'] as const)('%s never replaces a pause that is already set', async code => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    const { refuse } = await from.ask(0)
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 0 })
    await uploads.add([photo('b')], null)
    expect(uploads.view().pause).toBe('quota')
    refuse(code)
    await until(uploads, () => phases(uploads)[0] === 'queued')
    expect(uploads.view().pause).toBe('quota')
    expect(pauseTimers(setup)).toBe(1)
  })

  test('a pause that stops every upload replaces it', async () => {
    const setup = await rig()
    const from = service(() => 'busy')
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a')], null)
    await until(uploads, () => uploads.view().pause === 'busy')
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 0 })
    await uploads.add(picked([file('notes.txt')]), null)
    expect(uploads.view().pause).toBe('quota')
    expect(pauseTimers(setup)).toBe(1)
  })

  test.for(['busy', 'signed-out', 'storage'] as const)('%s pauses nothing any more once the last import that waits is cancelled', async code => {
    const setup = await rig()
    const release = setup.platform.hold('objects.put')
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(1), null)
    ;(await from.ask(0)).refuse(code)
    await until(uploads, () => uploads.view().pause === code)
    // The fourth waits as well, but for its turn and not for the pause.
    await uploads.add(picked(['a', 'b', 'c', 'd'].map(name => file(name))), null)
    uploads.cancel(uploads.view().jobs.find(({ origin }) => origin)!.id)
    expect(uploads.view().pause).toBe(null)
    expect(pauseTimers(setup)).toBe(0)
    release()
    await until(uploads, () => those(uploads, 'done').length === 4)
  })

  test('an import whose bytes are here goes on through it, its retries too', async () => {
    const setup = await rig({ failures: 1 })
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add([photo('a'), photo('b')], null)
    ;(await from.ask(1)).refuse('signed-out')
    await until(uploads, () => uploads.view().pause === 'signed-out')
    ;(await from.ask(0)).give(bytesOf('a'))
    await until(uploads, () => phases(uploads)[0] === 'done')
    expect(uploads.view()).toMatchObject({ pause: 'signed-out', jobs: [{ attempts: 1 }, { phase: 'queued' }] })
    expect(from.keys()).toEqual(['a', 'b'])
  })
})

describe('a storage that is out', () => {
  /** Uploads to an added storage whose first `refusals` puts are refused with `code`. */
  const outage = async (code: 'unavailable' | 'denied' | 'quota', refusals: number) => {
    const world = storageWorld()
    const device = await world.device()
    const primary = await device.storage.add(dav('Box', true))
    await device.storage.setPrimary(primary)
    let left = refusals
    device.wraps.set(primary, backend => ({
      ...backend,
      put: (...args) => (left-- > 0 ? Promise.reject(platformError(code, 'out')) : backend.put(...args)),
    }))
    const from = service(bytesOf)
    const uploads = createUploads({
      library: device.library,
      backends: device.backends,
      journal: (await rig()).journal,
      remote: from.remote,
      tabId: 'tab-a',
      presence: nobody,
      quota: () => null,
      refreshQuota: async () => {},
      media: fakeMedia(),
      schedule: () => () => {},
    })
    return { from, uploads }
  }

  test('refused twice, a photo is stored by its automatic retries with the bytes that are here, and nothing is paused', async () => {
    const { from, uploads } = await outage('unavailable', 2)
    await uploads.add([photo('a')], null)
    await done(uploads)
    expect(uploads.view()).toMatchObject({ pause: null, jobs: [{ attempts: 2 }] })
    expect(from.keys()).toEqual(['a'])
    uploads.close()
  })

  test.for(['unavailable', 'denied'] as const)('%s pauses fetching once photos have failed for it, and a retry fetches one of those again', async code => {
    const { from, uploads } = await outage(code, 9)
    await uploads.add(photos(4), null)
    await until(uploads, () => those(uploads, 'failed').length === 3)
    expect(uploads.view()).toMatchObject({ pause: 'busy', jobs: [{ error: code }, { error: code }, { error: code }, { phase: 'queued' }] })
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    uploads.retry(uploads.view().jobs[0]!.id)
    await until(uploads, () => those(uploads, 'done').length === 2)
    expect(from.keys()).toEqual(['p0', 'p1', 'p2', 'p0', 'p3'])
    uploads.close()
  })

  test.for([['busy'], [undefined]] as const)('that is away with the network, on which each fetch fails (%s), fails no photo, however long it takes', async ([code]) => {
    const setup = await rig()
    let isAway = true
    const from = service(key => (isAway ? undefined : bytesOf(key)))
    const uploads = setup.start({
      remote: from.remote,
      refreshQuota: async () => {
        if (isAway) throw platformError('unavailable', 'No network.')
      },
    })
    await uploads.add(photos(5), null)
    for (const index of [0, 1, 2]) (await from.ask(index)).refuse(code)
    await atRest(uploads)
    for (const wait of [5_000, 10_000, 20_000]) {
      expect(uploads.view()).toMatchObject({ pause: 'away', jobs: Array.from({ length: 5 }, () => ({ phase: 'queued', attempts: 0 })) })
      const looked = Promise.withResolvers<void>()
      const stop = uploads.subscribe(looked.resolve)
      setup.fire(wait)
      await looked.promise
      stop()
    }
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    isAway = false
    setup.fire(40_000)
    await done(uploads)
  })

  test('that does not even answer, photos wait with the bytes that are here, and all go on by themselves once it does', async () => {
    const setup = await rig()
    let isAway = true
    const noNetwork = () => Promise.reject(platformError('unavailable', 'No network.'))
    setup.backends.set(FKN_BACKEND, { ...setup.put.backend, put: (...given) => (isAway ? noNetwork() : setup.put.backend.put(...given)) })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote, refreshQuota: () => (isAway ? noNetwork() : Promise.resolve()) })
    await uploads.add(photos(5), null)
    await atRest(uploads)
    expect(uploads.view()).toMatchObject({ pause: 'away', jobs: Array.from({ length: 5 }, () => ({ phase: 'queued', attempts: 0 })) })
    expect(from.keys()).toEqual(['p0', 'p1', 'p2'])
    isAway = false
    setup.fire(5_000)
    await done(uploads)
    expect(from.keys()).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'])
  })

  test('FKN storage out fails only the photos in hand at each pause, and the rest go on after it', async () => {
    const setup = await rig({ failures: 18 })
    const from = service(bytesOf)
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(30), null)
    for (const failed of [3, 6]) {
      await until(uploads, () => those(uploads, 'failed').length === failed)
      expect(uploads.view().pause).toBe('busy')
      expect(from.keys()).toHaveLength(failed)
      setup.fire(PAUSE_MS)
    }
    await until(uploads, () => those(uploads, 'done').length === 24)
    expect(from.keys()).toHaveLength(30)
  })

  test('what is not an outage pauses nothing, nor does an upload from this device', async () => {
    const full = await outage('quota', 3)
    await full.uploads.add([photo('a')], null)
    await until(full.uploads, () => phases(full.uploads)[0] === 'failed')
    expect(full.uploads.view().pause).toBe(null)
    full.uploads.close()
    const out = await outage('unavailable', 3)
    await out.uploads.add(picked([file('notes.txt')]), null)
    await until(out.uploads, () => phases(out.uploads)[0] === 'failed')
    expect(out.uploads.view().pause).toBe(null)
    out.uploads.close()
  })
})

describe('busy', () => {
  test('leaves out the imports that wait, which a reload brings back', async () => {
    const setup = await rig()
    const from = service()
    const uploads = setup.start({ remote: from.remote })
    await uploads.add(photos(1), null)
    expect(uploads.busy()).toBe(true)
    ;(await from.ask(0)).refuse('signed-out')
    await until(uploads, () => uploads.view().pause === 'signed-out')
    expect(phases(uploads)).toEqual(['queued'])
    expect(uploads.busy()).toBe(false)
    setup.setQuota({ usedBytes: 0, limitBytes: 0, remaining: 0 })
    await uploads.add(picked([file('notes.txt')]), null)
    expect(phases(uploads)).toEqual(['queued', 'queued'])
    expect(uploads.busy()).toBe(true)
  })
})
