// Thousands of small pictures would be thousands of stored objects and commits; a pack is one of each, and every slice must read back exact.
import type { Backend } from '../../src/backends/port'
import type { PackSlice } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { newKey } from '../../src/crypto/dkc1'
import { FKN_BACKEND, PACK_MIME } from '../../src/domain/types'
import { createPackReader, createPackWriter } from '../../src/transfer/packs'
import { ACCOUNT } from '../library/helpers'
import { dav, pathsOf, storageWorld } from './storage-rig'

type Device = Awaited<ReturnType<ReturnType<typeof storageWorld>['device']>>

const bytes = (...values: number[]) => Uint8Array.from(values)

const setup = async (contents = ['c1', 'c2', 'c3']) => {
  const w = storageWorld()
  const d = await w.device()
  for (const id of contents) {
    await d.library.commit([{ e: 'content', id, g: 'blob', v: { size: 1, mime: 'image/jpeg', key: newKey() } }])
  }
  const timers: Array<{ run: () => void, ms: number, live: boolean }> = []
  let ids = 0
  const writer = (options: { limit?: number } = {}) => createPackWriter({
    parts: d.parts,
    newId: () => `pack${++ids}`,
    schedule: (run, ms) => {
      const timer = { run, ms, live: true }
      timers.push(timer)
      return () => {
        timer.live = false
      }
    },
    ...options,
  })
  const fire = () => {
    for (const timer of timers.filter(each => each.live)) {
      timer.live = false
      timer.run()
    }
  }
  const thumbsOf = (id: string) => d.library.view().contents.get(id)?.thumbs
  return { w, d, timers, writer, fire, thumbsOf, objects: () => w.server.objectUrls(ACCOUNT) }
}

const counting = (d: Device, id = FKN_BACKEND) => {
  const counts = { opens: 0, puts: 0, fail: 0 }
  d.wraps.set(id, (backend: Backend): Backend => ({
    ...backend,
    open: (...args) => {
      counts.opens++
      return backend.open(...args)
    },
    put: (...args) => {
      counts.puts++
      if (counts.fail > 0) {
        counts.fail--
        return Promise.reject(Object.assign(new Error('put failed'), { code: 'unavailable' }))
      }
      return backend.put(...args)
    },
  }))
  return counts
}

describe('the pack writer', () => {
  test('several pictures land in one pack, one commit, and each slice reads back exactly', async () => {
    const rig = await setup()
    const writer = rig.writer()
    const pictures = { c1: bytes(1, 2, 3), c2: bytes(4, 5), c3: bytes(6, 7, 8, 9) }
    for (const [id, picture] of Object.entries(pictures)) writer.add(id, picture, '#010203')
    await writer.flush()
    expect(rig.thumbsOf('c1')).toEqual({ grid: { pack: 'pack1', offset: 0, length: 3 }, tint: '#010203' })
    expect(rig.thumbsOf('c2')?.grid).toEqual({ pack: 'pack1', offset: 3, length: 2 })
    expect(rig.thumbsOf('c3')?.grid).toEqual({ pack: 'pack1', offset: 5, length: 4 })
    const pack = rig.d.library.view().contents.get('pack1')
    expect(pack).toMatchObject({ size: 9, mime: PACK_MIME })
    expect(pack?.replicas.map(replica => replica.backendId)).toEqual([FKN_BACKEND])
    expect(rig.objects()).toHaveLength(1)
    const reader = createPackReader({ parts: rig.d.parts })
    for (const [id, picture] of Object.entries(pictures)) expect(await reader.read(rig.thumbsOf(id)!.grid)).toEqual(picture)
  })

  test('it flushes once the buffer reaches the limit', async () => {
    const rig = await setup()
    const counts = counting(rig.d)
    const writer = rig.writer({ limit: 10 })
    writer.add('c1', new Uint8Array(6), '#000000')
    expect(counts.puts).toBe(0)
    writer.add('c2', new Uint8Array(6), '#000000')
    await writer.flush()
    expect(counts.puts).toBe(1)
    expect(rig.thumbsOf('c1')?.grid.pack).toBe('pack1')
    expect(rig.thumbsOf('c2')?.grid.pack).toBe('pack1')
  })

  test('it flushes 5 s after the last add, each add moving the timer', async () => {
    const rig = await setup()
    const writer = rig.writer()
    writer.add('c1', bytes(1), '#000000')
    writer.add('c2', bytes(2), '#000000')
    expect(rig.timers.filter(timer => timer.live).map(timer => timer.ms)).toEqual([5_000])
    expect(rig.timers).toHaveLength(2)
    rig.fire()
    await writer.flush()
    expect(rig.thumbsOf('c1')?.grid).toEqual({ pack: 'pack1', offset: 0, length: 1 })
    expect(rig.thumbsOf('c2')?.grid).toEqual({ pack: 'pack1', offset: 1, length: 1 })
  })

  test('a content deleted before the flush gets no thumbs, and the others do', async () => {
    const rig = await setup()
    const writer = rig.writer()
    writer.add('c1', bytes(1), '#000000')
    writer.add('c2', bytes(2), '#000000')
    await rig.d.library.commit([{ e: 'content', id: 'c1', g: 'dead', v: true }])
    await writer.flush()
    expect(rig.d.library.view().contents.has('c1')).toBe(false)
    expect(rig.thumbsOf('c2')?.grid).toEqual({ pack: 'pack1', offset: 1, length: 1 })
  })

  test('a content that already has thumbs keeps them', async () => {
    const rig = await setup()
    const writer = rig.writer()
    writer.add('c1', bytes(1), '#000000')
    await writer.flush()
    writer.add('c1', bytes(2), '#000000')
    writer.add('c2', bytes(3), '#000000')
    await writer.flush()
    expect(rig.thumbsOf('c1')?.grid.pack).toBe('pack1')
    expect(rig.thumbsOf('c2')?.grid.pack).toBe('pack2')
  })

  test('a pack whose contents are all gone is removed and never committed', async () => {
    const rig = await setup()
    const counts = counting(rig.d)
    const writer = rig.writer()
    writer.add('c1', bytes(1), '#000000')
    writer.add('c2', bytes(2), '#000000')
    await rig.d.library.commit([{ e: 'content', id: 'c1', g: 'dead', v: true }, { e: 'content', id: 'c2', g: 'dead', v: true }])
    await writer.flush()
    expect(counts.puts).toBe(1)
    expect(rig.objects()).toEqual([])
    expect(rig.d.library.view().contents.has('pack1')).toBe(false)
  })

  test('a failed store keeps the same pictures for the next flush', async () => {
    const rig = await setup()
    const counts = counting(rig.d)
    counts.fail = 1
    const writer = rig.writer()
    writer.add('c1', bytes(1, 1), '#000000')
    writer.add('c2', bytes(2, 2, 2), '#000000')
    await writer.flush()
    expect(rig.thumbsOf('c1')).toBeUndefined()
    expect(rig.objects()).toEqual([])
    writer.add('c3', bytes(3), '#000000')
    await writer.flush()
    expect(counts.puts).toBe(2)
    const reader = createPackReader({ parts: rig.d.parts })
    expect(await reader.read(rig.thumbsOf('c1')!.grid)).toEqual(bytes(1, 1))
    expect(await reader.read(rig.thumbsOf('c2')!.grid)).toEqual(bytes(2, 2, 2))
    expect(await reader.read(rig.thumbsOf('c3')!.grid)).toEqual(bytes(3))
    expect(rig.objects()).toHaveLength(1)
  })

  test('a store that keeps failing keeps only the newest 16 MiB', async () => {
    const rig = await setup(['c1', 'c2', 'c3', 'c4'])
    const counts = counting(rig.d)
    counts.fail = 2
    const writer = rig.writer({ limit: 64 * 1_048_576 })
    for (const id of ['c1', 'c2', 'c3']) writer.add(id, new Uint8Array(6 * 1_048_576), '#000000')
    await writer.flush()
    writer.add('c4', new Uint8Array(1), '#000000')
    await writer.flush()
    await writer.flush()
    expect(counts.puts).toBe(3)
    expect(rig.thumbsOf('c1')).toBeUndefined()
    expect(rig.thumbsOf('c2')?.grid).toEqual({ pack: 'pack3', offset: 0, length: 6 * 1_048_576 })
    expect(rig.thumbsOf('c3')?.grid.offset).toBe(6 * 1_048_576)
    expect(rig.thumbsOf('c4')?.grid.offset).toBe(12 * 1_048_576)
  })

  test('with a readable primary the pack sits under .drive/thumbs/', async () => {
    const rig = await setup()
    const primary = await rig.d.storage.add(dav('Disk', false))
    await rig.d.storage.setPrimary(primary)
    const writer = rig.writer()
    writer.add('c1', bytes(1, 2), '#000000')
    await writer.flush()
    expect(pathsOf(rig.w.storeOf(primary))).toEqual(['.drive/thumbs/pack1'])
    expect(rig.objects()).toEqual([])
    expect(await createPackReader({ parts: rig.d.parts }).read(rig.thumbsOf('c1')!.grid)).toEqual(bytes(1, 2))
  })
})

describe('the pack reader', () => {
  const packed = async (packs: number) => {
    const rig = await setup(Array.from({ length: packs }, (_, index) => `c${index}`))
    const writer = rig.writer()
    for (let index = 0; index < packs; index++) {
      writer.add(`c${index}`, bytes(index, index), '#000000')
      await writer.flush()
    }
    const slices = Array.from({ length: packs }, (_, index) => rig.thumbsOf(`c${index}`)!.grid)
    return { ...rig, slices, counts: counting(rig.d) }
  }

  test('a pack loads once for many slices, asked together or one after another', async () => {
    const rig = await setup()
    const writer = rig.writer()
    writer.add('c1', bytes(1), '#000000')
    writer.add('c2', bytes(2, 2), '#000000')
    writer.add('c3', bytes(3, 3, 3), '#000000')
    await writer.flush()
    const counts = counting(rig.d)
    const reader = createPackReader({ parts: rig.d.parts })
    const slices = ['c1', 'c2', 'c3'].map(id => rig.thumbsOf(id)!.grid)
    expect(await Promise.all(slices.map(slice => reader.read(slice)))).toEqual([bytes(1), bytes(2, 2), bytes(3, 3, 3)])
    expect(await reader.read(slices[1]!)).toEqual(bytes(2, 2))
    expect(counts.opens).toBe(1)
  })

  test('it keeps the last max packs', async () => {
    const rig = await packed(3)
    const reader = createPackReader({ parts: rig.d.parts, max: 2 })
    for (const slice of rig.slices) await reader.read(slice)
    expect(rig.counts.opens).toBe(3)
    await reader.read(rig.slices[2]!)
    await reader.read(rig.slices[1]!)
    expect(rig.counts.opens).toBe(3)
    await reader.read(rig.slices[0]!)
    expect(rig.counts.opens).toBe(4)
  })

  test('a slice outside its pack rejects', async () => {
    const rig = await packed(1)
    const reader = createPackReader({ parts: rig.d.parts })
    const slice = rig.slices[0]!
    const outside: PackSlice = { ...slice, offset: slice.offset + 1, length: slice.length }
    await expect(reader.read(outside)).rejects.toMatchObject({ code: 'invalid' })
    await expect(reader.read({ pack: 'missing', offset: 0, length: 1 })).rejects.toMatchObject({ code: 'not-found' })
    expect(await reader.read(slice)).toEqual(bytes(0, 0))
  })

  test('a failed load is tried again on the next read', async () => {
    const rig = await packed(1)
    let fail = true
    rig.d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      open: (...args) => (fail ? Promise.reject(Object.assign(new Error('down'), { code: 'unavailable' })) : backend.open(...args)),
    }))
    const reader = createPackReader({ parts: rig.d.parts })
    await expect(reader.read(rig.slices[0]!)).rejects.toMatchObject({ code: 'unavailable' })
    fail = false
    expect(await reader.read(rig.slices[0]!)).toEqual(bytes(0, 0))
  })
})
