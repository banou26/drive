// Photos stored before pictures existed, or by a tab that closed before its picture was made, get them in the background, once.
import type { Locks } from '../../src/library/library'

import { describe, expect, test } from 'vite-plus/test'

import { createBackfill } from '../../src/transfer/backfill'
import { png } from '../media/bytes'
import { fakeMedia } from '../media/fake'
import { addPhoto, manualPacks } from './photo-rig'
import { storageWorld } from './storage-rig'

const IMAGE = { kind: 'image', takenAt: 5, width: 640, height: 480 } as const

const setup = async (locks?: Locks) => {
  const w = storageWorld()
  const d = await w.device()
  const packs = manualPacks(d)
  const media = fakeMedia()
  const run = async (options: { media?: typeof media, locks?: Locks } = {}) => {
    const backfill = createBackfill({ parts: d.parts, media: options.media ?? media, packs, locks: options.locks ?? locks, deviceZone: () => 0 })
    backfill.kick()
    await backfill.idle()
    await packs.flush()
    return backfill
  }
  const contentOf = (id: string) => d.library.view().contents.get(id)
  return { w, d, packs, media, run, contentOf }
}

describe('the backfill', () => {
  test('an image content without thumbs gets them', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', png(640, 480), { media: IMAGE })
    await rig.run()
    expect(rig.contentOf(id)?.thumbs?.tint).toBe('#102030')
    expect(rig.media.calls.describe).toBe(0)
  })

  test('an image stored before this slice gets its media, then its thumbs', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', png(320, 200))
    await rig.run()
    expect(rig.contentOf(id)?.media).toEqual({ kind: 'image', takenAt: 1_600_000_000_000, width: 320, height: 200 })
    expect(rig.contentOf(id)?.thumbs).toBeDefined()
  })

  test.for([
    ['no declared type', '', 'p1.heic'],
    ['a generic declared type', 'application/octet-stream', 'P1.HEIF'],
  ] as const)('a file named .heic with %s gets its media and thumbs', async ([, mime, name]) => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', png(320, 200), { mime, name })
    await rig.run()
    expect(rig.contentOf(id)?.media).toMatchObject({ kind: 'image', width: 320, height: 200 })
    expect(rig.contentOf(id)?.thumbs).toBeDefined()
  })

  test('a file of no image type and no HEIC name is left alone', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', png(320, 200), { mime: '', name: 'p1.heic.txt' })
    await rig.run()
    expect(rig.contentOf(id)?.media).toBeUndefined()
    expect(rig.media.calls.describe).toBe(0)
  })

  test('a non-image is left alone', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 't1', new TextEncoder().encode('words'), { mime: 'text/plain' })
    const video = await addPhoto(rig.d, 'v1', new Uint8Array([1, 2, 3]), { mime: 'video/mp4', media: { ...IMAGE, kind: 'video' } })
    await rig.run()
    expect(rig.contentOf(id)?.media).toBeUndefined()
    expect(rig.contentOf(video)?.thumbs).toBeUndefined()
    expect(rig.media.calls).toMatchObject({ describe: 0, thumb: 0 })
  })

  test('a content whose declared type says image but whose bytes do not gets no media', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', new TextEncoder().encode('not a picture'))
    await rig.run()
    expect(rig.contentOf(id)?.media).toBeUndefined()
    expect(rig.media.calls.thumb).toBe(0)
  })

  test('a failing content is skipped, the next one still done, and the failing one not tried again', async () => {
    const rig = await setup()
    const bad = await addPhoto(rig.d, 'a', png(1, 1), { media: IMAGE })
    const good = await addPhoto(rig.d, 'b', png(2, 2), { media: IMAGE })
    const healthy = fakeMedia()
    let attempts = 0
    const media = fakeMedia({
      thumb: async (file, signal) => {
        attempts++
        if (attempts === 1) throw new Error('cannot decode')
        return healthy.thumb(file, signal)
      },
    })
    const backfill = await rig.run({ media })
    expect(rig.contentOf(bad)?.thumbs).toBeUndefined()
    expect(rig.contentOf(good)?.thumbs).toBeDefined()
    backfill.kick()
    await backfill.idle()
    expect(attempts).toBe(2)
  })

  test('nothing runs while another context holds the lock', async () => {
    const held = new Set<string>()
    const names: string[] = []
    const locks: Locks = {
      tryRun: async (name, run) => {
        names.push(name)
        if (held.has(name)) return null
        held.add(name)
        try {
          return await run()
        } finally {
          held.delete(name)
        }
      },
    }
    const rig = await setup(locks)
    const id = await addPhoto(rig.d, 'p1', png(4, 4), { media: IMAGE })
    const name = `drive:backfill:${rig.d.library.libraryId()}`
    held.add(name)
    await rig.run()
    expect(names).toEqual([name])
    expect(rig.media.calls.thumb).toBe(0)
    expect(rig.contentOf(id)?.thumbs).toBeUndefined()
    held.delete(name)
    await rig.run()
    expect(rig.contentOf(id)?.thumbs).toBeDefined()
  })

  test('a trashed photo is not backfilled', async () => {
    const rig = await setup()
    const id = await addPhoto(rig.d, 'p1', png(4, 4), { media: IMAGE })
    await rig.d.library.commit([{ e: 'file', id: 'p1', g: 'trash', v: 1 }])
    await rig.run()
    expect(rig.contentOf(id)?.thumbs).toBeUndefined()
    expect(rig.media.calls.thumb).toBe(0)
  })
})
