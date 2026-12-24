// The last two copies of a file can be taken off it at once: by two devices, or by one whose last write is stored hours
// later since it fell asleep. Nothing is removed then, and the file gets a copy again. Each of these orders lost a file once.
import type { Draft } from '../../src/domain/ops'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { downloadFile, openFile, zipPlan } from '../../src/transfer/download'
import { leaveCopy } from '../../src/transfer/policy'
import { purge } from '../../src/transfer/purge'
import { isKept } from '../../src/transfer/save'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { bySeed, drawing, turns } from './random'
import { cutIn, dav, pathsOf, replicaOn, storageWorld } from './storage-rig'

/** What a device stores that takes a copy off, as far as it knows of others that do the same. */
const takeOff = (device: Device, backendId: string): Promise<void> => {
  const content = device.library.view().contents.get('c-f1')!
  const drafts: Draft[] = [
    { e: 'content', id: 'c-f1', g: 'replica', k: backendId, v: null },
    ...leaveCopy(content, replicaOn(device.library, 'c-f1', backendId)!),
    { e: 'content', id: 'c-f1', g: 'omit', k: backendId, v: true },
  ]
  return device.library.commit(drafts)
}

/** `a.txt` on FKN and on Box, and two devices that have heard of nothing since. */
const setup = async (primary: 'fkn' | 'box' = 'fkn') => {
  const w = storageWorld()
  const phone = await w.device()
  const box = await phone.storage.add(dav('Box', false))
  if (primary === 'box') await phone.storage.setPrimary(box)
  await phone.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
  const desktop = await w.device()
  const objects = () => w.server.objectUrls('alice')
  const rounds = async () => {
    for (const device of [phone, desktop, phone, desktop]) {
      await device.library.sync()
      await device.pass()
    }
  }
  /** What there is once every device has heard of everything and done its part. */
  const settled = async () => {
    await rounds()
    const { replicas, omitted } = desktop.library.view().contents.get('c-f1')!
    return { on: replicas.map(({ backendId }) => backendId), omitted: [...omitted ?? []].sort(), fkn: objects().length, box: pathsOf(w.storeOf(box)) }
  }
  return { w, phone, desktop, box, objects, rounds, settled }
}

const downloaded = async (device: Device) => {
  let text = ''
  await downloadFile({ ...device.parts, save: async (_name, { read }) => {
    text = await new Response(read(new AbortController().signal)).text()
  } }, 'f1')
  return text
}

describe('a file whose last two copies are taken off at once', () => {
  test.for(['fkn', 'box'] as const)('gets one again on the default storage, here %s, and only then do both go', async primary => {
    const { phone, desktop, box, objects, settled } = await setup(primary)
    const [old] = objects()
    await Promise.all([takeOff(phone, FKN_BACKEND), takeOff(desktop, box)])
    expect(await settled()).toEqual(primary === 'fkn'
      ? { on: [FKN_BACKEND], omitted: [box], fkn: 1, box: [] }
      : { on: [box], omitted: [FKN_BACKEND], fkn: 0, box: [expect.stringMatching(/^a( \(\w+\))?\.txt$/)] })
    expect(objects()).not.toContain(old)
    expect(await desktop.read('a.txt')).toBe('one')
  })

  test('keeps both and can be opened for as long as it gets none', async () => {
    const { w, phone, desktop, box, objects, settled } = await setup()
    const before = objects()
    await Promise.all([takeOff(phone, FKN_BACKEND), takeOff(desktop, box)])
    for (const device of [phone, desktop]) device.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: () => Promise.reject(platformError('quota', 'full')) }))
    expect(await settled()).toEqual({ on: [], omitted: [FKN_BACKEND, box].sort(), fkn: 1, box: ['a.txt'] })
    expect(objects()).toEqual(before)
    for (const gone of [FKN_BACKEND, box]) {
      desktop.wraps.set(gone, backend => ({ ...backend, open: () => Promise.reject(platformError('not-found', 'gone')) }))
      expect(await downloaded(desktop)).toBe('one')
      expect(await openFile(desktop.parts, 'f1').then(source => new Response(source.read(0, 3)).text())).toBe('one')
      desktop.wraps.delete(gone)
    }
    const view = desktop.library.view()
    const node = view.nodes.get('f1')!
    expect(isFile(node) && isKept(view, node)).toBe(true)
    expect(zipPlan(view, ['f1']).entries[0]?.content.replicas).toHaveLength(2)
    expect(pathsOf(w.storeOf(box))).toEqual(['a.txt'])
  })

  test('lets both go once it is deleted for good', async () => {
    const { w, phone, desktop, box, objects, rounds } = await setup()
    await Promise.all([takeOff(phone, FKN_BACKEND), takeOff(desktop, box)])
    await phone.library.sync()
    await purge(phone.parts, ['f1'])
    await rounds()
    expect([objects(), pathsOf(w.storeOf(box)), desktop.library.view().contents.size]).toEqual([[], [], 0])
    await expect(openFile(desktop.parts, 'f1')).rejects.toMatchObject({ code: 'not-found' })
  })
})

const RUNS = 100

test(`no file is lost in ${RUNS} random orders of what takes copies off`, { timeout: 60_000 }, async () => {
  const lost: number[] = []
  await bySeed(RUNS, async seed => {
    const { next, pick, slow } = drawing(seed)
    const w = storageWorld()
    const sit = () => w.device({ files: files => ({ ...files, list: slow(files.list), read: slow(files.read), write: slow(files.write) }) })
    const first = await sit()
    const box = await first.storage.add(dav('Box', false))
    if (next() < 0.5) await first.storage.setPrimary(box)
    await first.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    const devices = [first, await sit(), await sit()]
    const commands: Array<(device: Device) => Promise<unknown>> = [
      device => createProviders(device.parts).set('f1', FKN_BACKEND, false),
      device => createProviders(device.parts).set('f1', box, false),
      device => createProviders(device.parts).set('f1', pick([FKN_BACKEND, box]), true),
      device => device.storage.evacuate(pick([FKN_BACKEND, box])),
      device => device.storage.remove(box),
      device => device.pass(),
    ]
    const running: Promise<unknown>[] = []
    for (let step = 0; step < 6; step++) {
      running.push(pick(commands)(pick(devices)).catch(() => {}))
      await turns(next() * 12)
    }
    await Promise.all(running)
    for (const device of [...devices, ...devices]) {
      await device.library.sync()
      await device.pass()
    }
    if (await (await w.device()).read('a.txt').catch(() => null) !== 'one') lost.push(seed)
  })
  expect(lost).toEqual([])
})

test('a copy that is only marked, since the tab was closed as it was taken off, is kept as it is when it is the last', async () => {
  const { w, phone, desktop, box, objects, settled } = await setup()
  const before = objects()
  await takeOff(phone, box)
  await phone.pass()
  await phone.library.commit([{ e: 'content', id: 'c-f1', g: 'omit', k: FKN_BACKEND, v: true }])
  expect(await settled()).toEqual({ on: [FKN_BACKEND], omitted: [box], fkn: 1, box: [] })
  expect(objects()).toEqual(before)
  expect(await desktop.read('a.txt')).toBe('one')
  expect(pathsOf(w.storeOf(box))).toEqual([])
})

test('a copy that one device moves while another, whose clock is ahead, takes it off where it was, stays', async () => {
  const w = storageWorld()
  const desktop = await w.device()
  const box = await desktop.storage.add(dav('Box', false))
  await desktop.addFile('f1', 'a.txt', 'one', [box])
  const phone = await w.device({ now: () => w.server.time() + 60 * 60_000 })
  await desktop.library.commit([{ e: 'file', id: 'f1', g: 'name', v: 'b.txt' }])
  // As one does that knows of another copy, which is gone by now.
  await Promise.all([desktop.pass(), takeOff(phone, box)])
  for (const device of [phone, desktop, phone]) {
    await device.library.sync()
    await device.pass()
  }
  expect(replicaOn(phone.library, 'c-f1', box)?.locator).toBe('b.txt')
  expect(await phone.read('b.txt')).toBe('one')
})

describe('the end of a link', () => {
  const linked = async () => {
    const rig = await setup('box')
    await shareFile({ ...rig.phone.parts, now: rig.w.server.time }, 'f1')
    await rig.desktop.library.sync()
    const { locator, key } = replicaOn(rig.phone.library, 'c-f1', FKN_BACKEND)!
    const opens = () => rig.phone.fkn.open({ backendId: FKN_BACKEND, locator, encrypted: true, storedSize: 0 }, key ?? rig.phone.library.view().contents.get('c-f1')!.key)
      .then(source => new Response(source.read(0, 3)).text(), () => null)
    expect(await opens()).toBe('one')
    return { ...rig, locator, opens }
  }

  test('leaves the copy it opened to a file that has lost its other one meanwhile, and opens nothing in the end', async () => {
    const { w, phone, desktop, box, opens, settled } = await linked()
    await stopSharing({ ...phone.parts, library: cutIn(phone.library, 2, () => takeOff(desktop, box)) }, 'f1')
    expect(await opens()).toBe('one')
    expect(await settled()).toMatchObject({ on: [box], fkn: 0 })
    expect(await desktop.read('a.txt')).toBe('one')
    expect(await opens()).toBe(null)
    expect(pathsOf(w.storeOf(box))).toHaveLength(1)
  })

  test('removes no copy before it is seen what other devices did', async () => {
    let isOut = false
    const w = storageWorld()
    const phone = await w.device({ files: files => ({ ...files, list: () => (isOut ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }) })
    const box = await phone.storage.add(dav('Box', false))
    await phone.storage.setPrimary(box)
    await phone.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, box])
    await shareFile({ ...phone.parts, now: w.server.time }, 'f1')
    const { commit } = phone.library
    let commits = 0
    const library = { ...phone.library, commit: async (drafts: readonly Draft[]) => {
      await commit(drafts)
      isOut = ++commits === 2
    } }
    await stopSharing({ ...phone.parts, library }, 'f1')
    expect(w.server.objectUrls('alice')).toHaveLength(1)
    isOut = false
    await phone.library.sync()
    await phone.pass()
    expect(w.server.objectUrls('alice')).toEqual([])
  })
})
