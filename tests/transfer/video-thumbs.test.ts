// A video's poster and seek previews go in one pack of its own, stored and committed at once, and never left behind
// when the video is gone, already has pictures, or the session ends first.
import type { Draft } from '../../src/domain/ops'
import type { Media } from '../../src/domain/types'
import type { Library } from '../../src/library/library'
import type { MediaTools } from '../../src/media/tools'
import type { VideoFrames } from '../../src/transfer/video-thumbs'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND, PACK_MIME } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createPackReader } from '../../src/transfer/packs'
import { purge } from '../../src/transfer/purge'
import { blobFile, createVideoThumbs } from '../../src/transfer/video-thumbs'
import { ACCOUNT } from '../library/helpers'
import { fakeMedia, PICTURE } from '../media/fake'
import { addVideo, framesOver } from './photo-rig'
import { dav, pathsOf, replicaOn, storageWorld } from './storage-rig'

const FILE = blobFile(new Blob([new Uint8Array(10_000)]))

const setup = async (frames: VideoFrames, media: MediaTools = fakeMedia()) => {
  const w = storageWorld()
  const d = await w.device()
  const commits: Draft[][] = []
  const library: Library = {
    ...d.library,
    commit: drafts => {
      commits.push([...drafts])
      return d.library.commit(drafts)
    },
  }
  let ids = 0
  const videos = createVideoThumbs({ parts: { library, backends: d.backends }, media, frames, newId: () => `vpack${++ids}` })
  const thumbsOf = (id: string) => d.library.view().contents.get(id)?.thumbs
  const packs = () => [...d.library.view().contents.values()].filter(content => content.mime === PACK_MIME)
  const reader = createPackReader({ parts: d.parts })
  return { w, d, videos, commits, thumbsOf, packs, reader }
}

describe('a video\'s pictures', () => {
  test.for([
    ['30 s', 30_000, 30_000, 30_000, 2_000, 15],
    ['10 min', 600_000, 600_000, 600_000, 5_000, 120],
    ['3 h', 10_800_000, 10_800_000, 10_800_000, 90_000, 120],
    ['not known, the file saying 10 min', undefined, 600_000, 600_000, 5_000, 120],
    ['known by nothing, 3 h long', undefined, null, 10_800_000, 10_000, 120],
  ] as const)('a duration %s: the previews are spaced and capped', async ([, durationMs, fileMs, realMs, every, count]) => {
    const frames = framesOver(realMs, fileMs)
    const rig = await setup(frames)
    const id = await addVideo(rig.d, 'v1', durationMs)
    await rig.videos.make(id, FILE)
    expect(frames.asked).toEqual([{ ...(durationMs === undefined ? {} : { durationMs }), width: 480, signal: expect.any(AbortSignal) }])
    const seek = rig.thumbsOf(id)?.seek
    expect(seek?.every).toBe(every)
    expect(seek?.frames).toHaveLength(count)
    expect((count - 1) * every < (fileMs ?? Infinity) && count * every >= (fileMs ?? 0)).toBe(true)
  })

  test('a duration only the file says is written to the media in the same commit, keeping every other field', async () => {
    const rig = await setup(framesOver(600_000))
    const id = await addVideo(rig.d, 'v1')
    const media: Media = { kind: 'video', takenAt: 5, zone: 540, width: 64, height: 48, camera: 'Pixel 8', place: [35.5, 139.25] }
    await rig.d.library.commit([{ e: 'content', id, g: 'media', v: media }])
    await rig.videos.make(id, FILE)
    expect(rig.d.library.view().contents.get(id)?.media).toEqual({ ...media, durationMs: 600_000 })
    expect(rig.commits.map(drafts => drafts.map(draft => `${draft.id} ${draft.g}`))).toEqual([['vpack1 blob', 'vpack1 replica', 'c-v1 media', 'c-v1 thumbs']])
  })

  test('a video whose media has its duration gets no media op, and one whose file says nothing keeps its media', async () => {
    const rig = await setup(framesOver(6_000, 99_000))
    const id = await addVideo(rig.d, 'v1', 6_000)
    await rig.videos.make(id, FILE)
    const silent = await setup(framesOver(6_000, null))
    const other = await addVideo(silent.d, 'v2')
    await silent.videos.make(other, FILE)
    expect(rig.d.library.view().contents.get(id)?.media?.durationMs).toBe(6_000)
    expect(silent.d.library.view().contents.get(other)?.media?.durationMs).toBeUndefined()
    expect([...rig.commits, ...silent.commits].flat().filter(draft => draft.g === 'media')).toEqual([])
  })

  test.for([
    ['a tenth of the duration in', 60_000, 3],
    ['the only one', 1, 0],
  ] as const)('the poster is the frame %s', async ([, realMs, index]) => {
    const given: number[][] = []
    const media = fakeMedia({ thumb: async file => {
      given.push([...new Uint8Array(await file.arrayBuffer())])
      return { bytes: PICTURE.slice(), width: 4, height: 3, tint: '#102030' }
    } })
    const rig = await setup(framesOver(realMs), media)
    await rig.videos.make(await addVideo(rig.d, 'v1', realMs), FILE)
    expect(given).toEqual([[7, index]])
  })

  test('the pack holds the poster first, then each preview, all read back exactly, in one commit', async () => {
    const rig = await setup(framesOver(6_000))
    const id = await addVideo(rig.d, 'v1', 6_000)
    await rig.videos.make(id, FILE)
    const thumbs = rig.thumbsOf(id)!
    expect(thumbs.grid).toEqual({ pack: 'vpack1', offset: 0, length: PICTURE.length })
    expect(thumbs.tint).toBe('#102030')
    expect(await rig.reader.read(thumbs.grid)).toEqual(PICTURE)
    const frames = await Promise.all(thumbs.seek!.frames.map(slice => rig.reader.read(slice)))
    expect(frames).toEqual([Uint8Array.of(7, 0), Uint8Array.of(7, 1), Uint8Array.of(7, 2)])
    expect(rig.packs().map(pack => pack.size)).toEqual([PICTURE.length + 6])
    expect(rig.commits.map(drafts => drafts.map(draft => `${draft.id} ${draft.g}`))).toEqual([['vpack1 blob', 'vpack1 replica', 'c-v1 thumbs']])
  })

  test('a preview with no frame at its own time shows the nearest one, each stored once', async () => {
    const frames: VideoFrames = async () => ({
      durationMs: 8_000,
      every: 2_000,
      frames: [0, 6_000].map(at => ({ at, blob: new Blob([Uint8Array.of(7, at / 1_000)]) })),
    })
    const rig = await setup(frames)
    const id = await addVideo(rig.d, 'v1', 8_000)
    await rig.videos.make(id, FILE)
    const seek = rig.thumbsOf(id)!.seek!
    const read = await Promise.all(seek.frames.map(slice => rig.reader.read(slice)))
    expect(read.map(bytes => bytes[1])).toEqual([0, 0, 6, 6])
    expect(rig.packs()[0]?.size).toBe(PICTURE.length + 4)
  })

  test.for([
    ['is gone', 'dead'],
    ['already has pictures', 'thumbs'],
  ] as const)('a video that %s once its frames are made leaves no pack behind', async ([, change]) => {
    let rig: Awaited<ReturnType<typeof setup>> | null = null
    const base = framesOver(6_000)
    const frames: VideoFrames = async (file, options) => {
      const made = await base(file, options)
      const drafts: Draft[] = change === 'dead'
        ? [{ e: 'file', id: 'v1', g: 'dead', v: true }, { e: 'content', id: 'c-v1', g: 'dead', v: true }]
        : [{ e: 'content', id: 'c-v1', g: 'thumbs', v: { grid: { pack: 'other', offset: 0, length: 1 }, tint: '#000000' } }]
      await rig!.d.library.commit(drafts)
      return made
    }
    rig = await setup(frames)
    const id = await addVideo(rig.d, 'v1', 6_000)
    const objects = rig.w.server.objectUrls(ACCOUNT).length
    await rig.videos.make(id, FILE)
    expect(rig.w.server.objectUrls(ACCOUNT)).toHaveLength(objects)
    expect(rig.packs()).toEqual([])
    expect(rig.commits).toEqual([])
  })

  test('no frame stores nothing, and the video is not tried again', async () => {
    const frames = framesOver(0)
    const rig = await setup(frames)
    const id = await addVideo(rig.d, 'v1', 6_000)
    const objects = rig.w.server.objectUrls(ACCOUNT).length
    await rig.videos.make(id, FILE)
    await rig.videos.make(id, FILE)
    expect(frames.asked).toHaveLength(1)
    expect(rig.thumbsOf(id)).toBeUndefined()
    expect(rig.w.server.objectUrls(ACCOUNT)).toHaveLength(objects)
  })

  test('closing mid-way stores nothing', async () => {
    let rig: Awaited<ReturnType<typeof setup>> | null = null
    const media = fakeMedia({ shrink: async (file, _edge, _quality, signal) => {
      rig!.videos.close()
      signal?.throwIfAborted()
      return new Uint8Array(await file.arrayBuffer())
    } })
    rig = await setup(framesOver(6_000), media)
    const id = await addVideo(rig.d, 'v1', 6_000)
    const objects = rig.w.server.objectUrls(ACCOUNT).length
    await rig.videos.make(id, FILE)
    expect(rig.thumbsOf(id)).toBeUndefined()
    expect(rig.w.server.objectUrls(ACCOUNT)).toHaveLength(objects)
    expect(rig.packs()).toEqual([])
  })
})

describe('a video\'s pack on storage', () => {
  test.for([
    ['waits out one that is away for 5 minutes', 10, true],
    ['is given up after that', 11, false],
  ] as const)('%s', async ([, failures, isStored]) => {
    const w = storageWorld()
    const device = await w.device()
    const { library } = device
    const waits: number[] = []
    let puts = 0
    const fkn = device.backends().get(FKN_BACKEND)!
    const put: typeof fkn.put = (...given) => (++puts > failures ? fkn.put(...given) : Promise.reject(platformError('unavailable', 'No network.')))
    const videos = createVideoThumbs({
      parts: { library, backends: () => new Map([[FKN_BACKEND, { ...fkn, put }]]) },
      media: fakeMedia(),
      frames: framesOver(6_000),
      sleep: async ms => void waits.push(ms),
    })
    const id = await addVideo(device, 'v1', 6_000)
    await videos.make(id, FILE)
    expect(waits).toEqual(Array(10).fill(30_000))
    expect(library.view().contents.get(id)?.thumbs !== undefined).toBe(isStored)
  })

  test('with a readable primary the pack sits under .drive/thumbs/', async () => {
    const rig = await setup(framesOver(6_000))
    const disk = await rig.d.storage.add(dav('Disk', false))
    await rig.d.storage.setPrimary(disk)
    await rig.videos.make(await addVideo(rig.d, 'v1', 6_000), FILE)
    expect(pathsOf(rig.w.storeOf(disk))).toContain('.drive/thumbs/vpack1')
  })

  test('a mirror gets a copy of the pack, and purging the video removes its copies and then the pack', async () => {
    const rig = await setup(framesOver(6_000))
    await rig.videos.make(await addVideo(rig.d, 'v1', 6_000), FILE)
    const mirror = await rig.d.storage.add(dav('Mirror', true, true))
    await rig.d.pass()
    expect(replicaOn(rig.d.library, 'vpack1', mirror)).toBeDefined()
    expect(replicaOn(rig.d.library, 'vpack1', FKN_BACKEND)).toBeDefined()
    await purge(rig.d.parts, ['v1'])
    await rig.d.pass()
    expect(rig.w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(pathsOf(rig.w.storeOf(mirror))).toEqual([])
    expect(rig.d.library.view().contents.has('vpack1')).toBe(false)
  })
})
