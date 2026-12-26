// An upload learns its file's hash and media on the way in: the same bytes are never stored twice, and a photo gets its picture.
import type { FileNode } from '../../src/domain/types'
import type { MediaTools } from '../../src/media/tools'
import type { Platform } from '../../src/platform/port'
import type { PackWriter } from '../../src/transfer/packs'
import type { Uploads } from '../../src/transfer/uploads'

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { describe, expect, test, vi } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { dayKey } from '../../src/domain/photos'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createPackReader, createPackWriter } from '../../src/transfer/packs'
import { purge } from '../../src/transfer/purge'
import { createVideoThumbs } from '../../src/transfer/video-thumbs'
import { ACCOUNT, folder, gate, world } from '../library/helpers'
import { asciiTag, jpeg, png, tiff } from '../media/bytes'
import { fakeMedia, PICTURE } from '../media/fake'
import { named, phases, picked, rig, until } from './helpers'
import { bytesOf, photo as remote, service } from './import-rig'
import { framesOver } from './photo-rig'

const MODIFIED = 1_700_000_000_000
const photo = (name: string, bytes: Uint8Array<ArrayBuffer> = png(640, 480, 32)) => new File([bytes], name, { type: 'image/png', lastModified: MODIFIED })
const text = (name: string, body: string) => new File([body], name, { type: 'text/plain', lastModified: MODIFIED })
const sha256 = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex')

const done = (uploads: Parameters<typeof phases>[0]) => until(uploads, () => phases(uploads).every(phase => phase === 'done'))

const contentOf = (setup: Awaited<ReturnType<typeof rig>>, name: string, index = 0) => {
  const node = named(setup.library, name)[index]
  return node && isFile(node) ? setup.library.view().contents.get(node.contentId) : undefined
}

describe('what an upload commits', () => {
  test('the creation batch carries the sha256 and the media', async () => {
    const setup = await rig()
    const uploads = setup.start()
    const bytes = png(640, 480, 32)
    await uploads.add(picked([photo('photo.png', bytes), text('notes.txt', 'hello')]), null)
    await done(uploads)
    expect(contentOf(setup, 'photo.png')).toMatchObject({
      sha256: sha256(bytes),
      media: { kind: 'image', takenAt: MODIFIED, width: 640, height: 480 },
    })
    expect(contentOf(setup, 'notes.txt')?.sha256).toBe(sha256('hello'))
    expect(contentOf(setup, 'notes.txt')?.media).toBeUndefined()
    const other = await setup.look()
    expect([...other.view().contents.values()].filter(content => content.media).length).toBe(1)
  })

  test('a failed hash and a failed describe still upload, with neither', async () => {
    const setup = await rig()
    const failing: MediaTools = fakeMedia({
      hash: () => Promise.reject(new Error('no hash')),
      describe: () => Promise.reject(new Error('no media')),
    })
    const uploads = setup.start({ media: failing })
    await uploads.add(picked([photo('photo.png')]), null)
    await done(uploads)
    const content = contentOf(setup, 'photo.png')
    expect(content?.sha256).toBeUndefined()
    expect(content?.media).toBeUndefined()
  })

  test('the commit waits for the hash and the media', async () => {
    const setup = await rig()
    let finish = () => {}
    const held = new Promise<void>(resolve => {
      finish = resolve
    })
    const media = fakeMedia()
    const slow = fakeMedia({ hash: async (file, signal) => {
      await held
      return media.hash(file, signal)
    } })
    const uploads = setup.start({ media: slow })
    await uploads.add(picked([text('a.txt', 'abc')]), null)
    await setup.put.settled()
    expect(named(setup.library, 'a.txt')).toEqual([])
    finish()
    await done(uploads)
    expect(contentOf(setup, 'a.txt')?.sha256).toBe(sha256('abc'))
  })
})

describe('the zone an import comes with', () => {
  const CALIFORNIA = -420
  const TOKYO = 540
  const taken = (offset: string[] = []) => jpeg(tiff(true, { root: [], exif: [asciiTag(0x9003, '2018:05:01 10:00:00'), ...offset.map(text => asciiTag(0x9011, text))] }))
  const at = Date.UTC(2018, 4, 1, 17)

  test.for([
    ['a photo that says when but not where', taken(), CALIFORNIA, { takenAt: at, zone: CALIFORNIA }, '2018-05-01'],
    ['a photo from where UTC is the time', taken(), 0, { takenAt: Date.UTC(2018, 4, 1, 10), zone: 0 }, '2018-05-01'],
    ['a photo that says both keeps its own', taken(['+02:00']), CALIFORNIA, { takenAt: Date.UTC(2018, 4, 1, 8), zone: 120 }, '2018-05-01'],
    ['a picture that says neither', png(640, 480), CALIFORNIA, { takenAt: at, zone: CALIFORNIA }, '2018-05-01'],
    ['a video', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]), CALIFORNIA, { kind: 'video', takenAt: at, zone: CALIFORNIA }, '2018-05-01'],
    ['a photo of an import with no zone, as an upload', taken(), undefined, { takenAt: Date.UTC(2018, 4, 1, 1) }, '2018-05-01'],
    ['a zone the library refuses', png(640, 480), 900, { takenAt: at }, '2018-05-02'],
  ] as const)('%s', async ([, bytes, zone, expected, day]) => {
    const setup = await rig()
    const uploads = setup.start({ remote: service(() => new Blob([bytes])).remote, deviceZone: () => TOKYO })
    await uploads.add([remote('a', { zone, modifiedAt: at })], null)
    await done(uploads)
    const media = contentOf(setup, 'a.png')?.media
    expect(media).toMatchObject(expected)
    expect(media?.zone).toBe('zone' in expected ? expected.zone : undefined)
    expect(dayKey(media!, TOKYO)).toBe(day)
  })
})

describe('the same bytes again', () => {
  test('into another folder: a file on the same content, and nothing stored', async () => {
    const setup = await rig()
    await setup.library.commit(folder('other', 'Other'))
    const uploads = setup.start()
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    await uploads.add(picked([text('b.txt', 'same bytes')]), 'other')
    await done(uploads)
    expect(setup.put.calls()).toBe(1)
    expect(setup.server.objectUrls(ACCOUNT)).toHaveLength(1)
    const [a] = named(setup.library, 'a.txt')
    const [b] = named(setup.library, 'b.txt')
    expect(b && isFile(b) && b.parentId).toBe('other')
    expect(a && isFile(a) && b && isFile(b) && a.contentId === b.contentId).toBe(true)
    expect(setup.library.view().contents.size).toBe(1)
    expect(uploads.view().jobs.map(job => job.duplicate)).toEqual([undefined, undefined])
  })

  test('with the same name into the same folder: done as a duplicate, nothing added', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    const before = setup.library.view()
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    expect(uploads.view().jobs.map(job => job.duplicate)).toEqual([undefined, true])
    expect(setup.put.calls()).toBe(1)
    expect(named(setup.library, 'a.txt')).toHaveLength(1)
    expect(setup.library.view()).toBe(before)
    expect(await setup.journal.all()).toEqual([])
  })

  test('with the same name over a trashed copy: a new file on the same content', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    await setup.library.commit([{ e: 'file', id: named(setup.library, 'a.txt')[0]!.id, g: 'trash', v: 1 }])
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    expect(uploads.view().jobs.map(job => job.duplicate)).toEqual([undefined, undefined])
    expect(named(setup.library, 'a.txt')).toHaveLength(2)
    expect(setup.put.calls()).toBe(1)
  })

  test('the same size with other bytes uploads normally', async () => {
    const setup = await rig()
    const uploads = setup.start()
    await uploads.add(picked([text('a.txt', 'aaaa')]), null)
    await done(uploads)
    await uploads.add(picked([text('a.txt', 'bbbb')]), null)
    await done(uploads)
    expect(setup.put.calls()).toBe(2)
    expect(named(setup.library, 'a.txt')).toHaveLength(2)
    expect(setup.library.view().contents.size).toBe(2)
  })

  test('a content without a sha256 never matches', async () => {
    const setup = await rig()
    const backend = createFknBackend(setup.platform.objects)
    const { replica: { backendId, ...replica }, key } = await backend.put(new Blob(['same bytes']))
    await setup.library.commit([
      { e: 'content', id: 'old', g: 'blob', v: { size: 10, mime: 'text/plain', key } },
      { e: 'content', id: 'old', g: 'replica', k: backendId, v: replica },
      { e: 'file', id: 'f-old', g: 'born', v: 1 },
      { e: 'file', id: 'f-old', g: 'name', v: 'a.txt' },
      { e: 'file', id: 'f-old', g: 'parent', v: null },
      { e: 'file', id: 'f-old', g: 'body', v: { contentId: 'old', modifiedAt: 1 } },
    ])
    const uploads = setup.start()
    await uploads.add(picked([text('a.txt', 'same bytes')]), null)
    await done(uploads)
    expect(setup.put.calls()).toBe(1)
    expect(setup.library.view().contents.size).toBe(2)
    expect(uploads.view().jobs[0]?.duplicate).toBeUndefined()
  })

  describe('while another device deletes them for good', () => {
    const setups = async (files?: (files: Platform['files']) => Platform['files']) => {
      const first = await rig()
      const uploads = first.start()
      await uploads.add(picked([text('a.txt', 'same bytes')]), null)
      await done(uploads)
      const second = await rig({ shared: first, tabId: 'tab-b', files })
      const { id, contentId } = named(first.library, 'a.txt')[0] as FileNode
      return { second, contentId, purging: () => purge({ library: first.library, backends: () => first.backends }, [id]), first }
    }

    const again = async (second: Awaited<ReturnType<typeof rig>>, name = 'b.txt') => {
      const uploads = second.start()
      await uploads.add(picked([text(name, 'same bytes')]), null)
      await done(uploads)
      return second.library.view().contents.get((named(second.library, name)[0] as FileNode).contentId)
    }

    test.for([['is removing its copies', false], ['has removed them', true]] as const)('one that %s: stored again', async ([, gone]) => {
      const { first, second, contentId, purging } = await setups()
      await purging()
      if (gone) await first.library.commit([{ e: 'content', id: contentId, g: 'dead', v: true }])
      expect(second.library.view().contents.has(contentId)).toBe(true)
      const content = await again(second)
      expect(content?.replicas).toHaveLength(1)
      expect(content?.id).not.toBe(contentId)
      expect(second.put.calls()).toBe(1)
    })

    test('under the same name in the same folder: stored again, and not taken for one that is there', async () => {
      const { second, purging } = await setups()
      await purging()
      expect((await again(second, 'a.txt'))?.replicas).toHaveLength(1)
      expect(second.put.calls()).toBe(1)
    })

    test('and began just as the file was made over them: stored again', async () => {
      let begin: (() => Promise<void>) | null = null
      const { second, contentId, purging } = await setups(files => ({ ...files, write: async (path, data) => {
        const deleting = path.startsWith('v2/log/') && begin
        begin = null
        if (deleting) await deleting()
        return files.write(path, data)
      } }))
      begin = purging
      const content = await again(second)
      expect(content?.replicas).toHaveLength(1)
      expect(content?.id).not.toBe(contentId)
    })

    test.for([
      ['by itself', (uploads: Uploads) => uploads.cancel(uploads.view().jobs[0]!.id)],
      ['with all others', (uploads: Uploads) => uploads.cancelAll()],
    ] as const)('and that is cancelled then, %s: no file stays', async ([, cancel]) => {
      let begin: (() => Promise<void>) | null = null
      const { second, purging } = await setups(files => ({ ...files, write: async (path, data) => {
        const deleting = path.startsWith('v2/log/') && begin
        begin = null
        if (deleting) await deleting()
        return files.write(path, data)
      } }))
      begin = purging
      let begun = () => {}
      const storing = new Promise<void>(resolve => { begun = resolve })
      second.backends.set(FKN_BACKEND, { ...second.backends.get(FKN_BACKEND)!, put: () => {
        begun()
        return new Promise(() => {})
      } })
      const uploads = second.start()
      await uploads.add(picked([text('b.txt', 'same bytes')]), null)
      await storing
      expect(named(second.library, 'b.txt')).toHaveLength(1)
      cancel(uploads)
      expect(phases(uploads)).toEqual(['cancelled'])
      expect(named(second.library, 'b.txt')).toEqual([])
    })

    test('and it cannot be told whether it does, under the same name in the same folder: not stored again', async () => {
      let lost = false
      const { second } = await setups(files => ({
        ...files,
        list: () => (lost ? Promise.reject(platformError('unavailable', 'offline')) : files.list()),
      }))
      lost = true
      await again(second, 'a.txt')
      expect([second.put.calls(), named(second.library, 'a.txt').length]).toEqual([0, 1])
    })

    test('and it cannot be told whether it does: stored again', async () => {
      let lost = false
      const { second, contentId } = await setups(files => ({
        ...files,
        write: async (path, data) => {
          await files.write(path, data)
          lost = true
        },
        list: () => (lost ? Promise.reject(platformError('unavailable', 'offline')) : files.list()),
      }))
      const content = await again(second)
      expect(content?.id).not.toBe(contentId)
      expect(second.put.calls()).toBe(1)
    })
  })

  test('a file of a size no content has starts storing before its hash is known', async () => {
    const setup = await rig()
    const first = setup.start()
    await first.add(picked([text('a.txt', 'abc')]), null)
    await done(first)
    const release = setup.platform.hold('objects.put')
    const never = fakeMedia({ hash: () => new Promise(() => {}) })
    const uploads = setup.start({ media: never })
    await uploads.add(picked([text('b.txt', 'abcd'), text('c.txt', 'xyz')]), null)
    expect(setup.put.flying()).toBe(1)
    expect(phases(uploads)).toEqual(['uploading', 'uploading'])
    release()
  })
})

describe('pictures', () => {
  const packWriter = (setup: Awaited<ReturnType<typeof rig>>) => {
    const writer = createPackWriter({ parts: { library: setup.library, backends: () => setup.backends }, schedule: () => () => {} })
    let added = () => {}
    const arrived = new Promise<void>(resolve => {
      added = resolve
    })
    const packs: PackWriter = {
      ...writer,
      add: (...args) => {
        writer.add(...args)
        added()
      },
    }
    return { packs, arrived, flush: writer.flush }
  }

  test('a photo gets its picture after its commit, and the content gets thumbs', async () => {
    const setup = await rig()
    const media = fakeMedia()
    const writer = packWriter(setup)
    const uploads = setup.start({ media, packs: writer.packs })
    await uploads.add(picked([photo('photo.png'), text('notes.txt', 'hello')]), null)
    await done(uploads)
    await writer.arrived
    expect(media.calls.thumb).toBe(1)
    await writer.flush()
    const thumbs = contentOf(setup, 'photo.png')?.thumbs
    expect(thumbs?.tint).toBe('#102030')
    expect(await createPackReader({ parts: { library: setup.library, backends: () => setup.backends } }).read(thumbs!.grid)).toEqual(PICTURE)
    expect(contentOf(setup, 'notes.txt')?.thumbs).toBeUndefined()
  })

  test('the pictures of several photos are stored together, as soon as the last upload is done', async () => {
    const setup = await rig()
    const uploads = setup.start({ media: fakeMedia(), packs: packWriter(setup).packs })
    await uploads.add(picked([photo('a.png'), photo('b.png', png(640, 480, 33)), photo('c.png', png(640, 480, 34)), text('notes.txt', 'hello')]), null)
    await done(uploads)
    const packsOf = () => ['a.png', 'b.png', 'c.png'].map(name => contentOf(setup, name)?.thumbs?.grid.pack)
    await vi.waitFor(() => expect(packsOf()).toEqual(Array(3).fill(expect.any(String))))
    expect(new Set(packsOf()).size).toBe(1)
  })

  test('a video gets its poster and previews after its commit, read from the picked file', async () => {
    const setup = await rig()
    const clip = readFileSync(new URL('../e2e/media/clip.mkv', import.meta.url))
    const base = framesOver(2_000)
    let first: ArrayBuffer | null = null
    const videos = createVideoThumbs({
      parts: { library: setup.library, backends: () => setup.backends },
      media: fakeMedia(),
      frames: async (file, options) => {
        first = await file.read(0, 4)
        return base(file, options)
      },
    })
    const uploads = setup.start({ videos })
    await uploads.add(picked([new File([clip], 'clip.mkv', { type: 'video/x-matroska', lastModified: MODIFIED })]), null)
    await done(uploads)
    await expect.poll(() => contentOf(setup, 'clip.mkv')?.thumbs).toBeDefined()
    expect(contentOf(setup, 'clip.mkv')?.media).toMatchObject({ kind: 'video', durationMs: 2_000 })
    expect(contentOf(setup, 'clip.mkv')?.thumbs?.seek).toMatchObject({ every: 2_000, frames: [expect.anything()] })
    expect(new Uint8Array(first!)).toEqual(new Uint8Array(clip.subarray(0, 4)))
  })

  test('no picture is asked for before the commit', async () => {
    const shared = world()
    let writes: ReturnType<typeof gate> | null = null
    const setup = await rig({
      shared,
      files: files => {
        writes = gate(files, 'write', path => path.startsWith('v2/log/'))
        return writes.files
      },
    })
    const media = fakeMedia()
    const writer = packWriter(setup)
    const uploads = setup.start({ media, packs: writer.packs })
    await uploads.add(picked([photo('photo.png')]), null)
    await writes!.arrived
    expect(media.calls.thumb).toBe(0)
    writes!.release()
    await writer.arrived
    expect(media.calls.thumb).toBe(1)
  })

})

describe('a stored job after a reload', () => {
  test('commits with what the upload had learned, however often it is reloaded', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const bytes = png(640, 480, 32)
    for (const tabId of ['tab-a', 'tab-b']) {
      let writes: ReturnType<typeof gate> | null = null
      const setup = await rig({
        shared,
        journal,
        tabId,
        files: files => {
          writes = gate(files, 'write', path => path.startsWith('v2/log/'))
          return writes.files
        },
      })
      const uploads = setup.start()
      if (tabId === 'tab-a') await uploads.add(picked([photo('photo.png', bytes)]), null)
      else await uploads.recover()
      await writes!.arrived
      expect(phases(uploads)).toEqual(['stored'])
      uploads.close()
    }
    const last = await rig({ shared, journal, tabId: 'tab-c' })
    const uploads = last.start()
    await uploads.recover()
    await done(uploads)
    expect(last.put.calls()).toBe(0)
    expect(contentOf(last, 'photo.png')).toMatchObject({
      sha256: sha256(bytes),
      media: { kind: 'image', takenAt: MODIFIED, width: 640, height: 480 },
      replicas: [{ backendId: FKN_BACKEND }],
    })
  })

  test('that had learned nothing yet still commits, without media', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ media: fakeMedia({ hash: () => new Promise(() => {}) }) })
    await a.add(picked([photo('photo.png')]), null)
    await until(a, () => phases(a)[0] === 'stored')
    a.close()
    const second = await rig({ shared, journal, tabId: 'tab-b' })
    const b = second.start()
    await b.recover()
    await done(b)
    expect(second.put.calls()).toBe(0)
    const content = contentOf(second, 'photo.png')
    expect(content?.replicas.map(replica => replica.backendId)).toEqual([FKN_BACKEND])
    expect(content?.media).toBeUndefined()
    expect(content?.sha256).toBeUndefined()
  })

  test('of an import that had learned nothing yet fetches it again, so its media is never lost', async () => {
    const shared = world()
    const journal = createMemoryJobStore()
    const first = await rig({ shared, journal })
    const a = first.start({ remote: service(bytesOf).remote, media: fakeMedia({ hash: () => new Promise(() => {}) }) })
    await a.add([remote('a')], null)
    await until(a, () => phases(a)[0] === 'stored')
    a.close()
    const second = await rig({ shared, journal, tabId: 'tab-b' })
    const b = second.start({ remote: service(bytesOf).remote })
    await b.recover()
    await done(b)
    expect(named(second.library, 'a.png')).toHaveLength(1)
    expect(contentOf(second, 'a.png')).toMatchObject({ sha256: expect.any(String), media: { kind: 'image' } })
  })
})
