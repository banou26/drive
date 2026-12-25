// Devices share one account with no compare-and-set, so what one stores must reach the others however reads interleave.
import { describe, expect, test } from 'vite-plus/test'

import type { Op } from '../../src/domain/ops'

import { decodeRoot, encodeRoot } from '../../src/library/codec'
import { LOG_PREFIX, ROOT_PATH, segmentPath, SNAP_PREFIX } from '../../src/domain/ops'
import { commitFolders, file, folder, gate, hub, logs, plain, snaps, tick, world } from './helpers'

describe('commit and sync', () => {
  test('a commit resolves once its segment is stored, and another device reads it', async () => {
    const { device, open, paths } = world()
    const deviceA = device()
    const a = open(deviceA.files, { writer: 'writerA01' })
    const b = open(device().files)
    await a.sync()
    await b.sync()
    const release = deviceA.hold('files.write')
    let resolved = false
    const committed = a.commit(file('f1', 'notes')).then(() => {
      resolved = true
    })
    expect(a.view().nodes.get('f1')?.name).toBe('notes')
    expect(a.pending()).toBe(true)
    await tick()
    expect(resolved).toBe(false)
    expect(paths()).not.toContain(segmentPath('writerA01', 1))
    release()
    await committed
    expect(paths()).toContain(segmentPath('writerA01', 1))
    expect(a.pending()).toBe(false)
    await b.sync()
    expect(plain(b.view())).toEqual(plain(a.view()))
    expect(b.view().nodes.get('f1')?.name).toBe('notes')
  })

  test('a rename and a move of one file made apart both survive on both devices', async () => {
    const { device, open } = world()
    const a = open(device().files)
    const b = open(device().files)
    await a.sync()
    await a.commit([...folder('d1'), ...file('f1', 'old')])
    await b.sync()
    await Promise.all([
      a.commit([{ e: 'file', id: 'f1', g: 'name', v: 'renamed' }]),
      b.commit([{ e: 'file', id: 'f1', g: 'parent', v: 'd1' }]),
    ])
    await a.sync()
    await b.sync()
    expect(a.view().nodes.get('f1')).toMatchObject({ name: 'renamed', parentId: 'd1' })
    expect(plain(b.view())).toEqual(plain(a.view()))
  })

  test('two renames converge on one name', async () => {
    const { device, open } = world()
    const a = open(device().files)
    const b = open(device().files)
    await a.sync()
    await a.commit(file('f1', 'old'))
    await b.sync()
    await Promise.all([
      a.commit([{ e: 'file', id: 'f1', g: 'name', v: 'from-a' }]),
      b.commit([{ e: 'file', id: 'f1', g: 'name', v: 'from-b' }]),
    ])
    await a.sync()
    await b.sync()
    expect(['from-a', 'from-b']).toContain(a.view().nodes.get('f1')?.name)
    expect(plain(b.view())).toEqual(plain(a.view()))
  })

  test('a reload with a new writer id reads the first writer\'s segments', async () => {
    const { device, open } = world()
    const deviceA = device()
    const first = open(deviceA.files, { writer: 'writerOne1' })
    await first.sync()
    await first.commit(folder('d1'))
    await first.commit(file('f1', 'notes', 'd1'))
    first.close()
    const second = open(deviceA.files)
    await second.sync()
    expect(plain(second.view())).toEqual(plain(first.view()))
    expect(second.view().nodes.size).toBe(2)
  })

  test('a channel delivers a stored commit with no sync', async () => {
    const { device, open } = world()
    const channel = hub()
    const a = open(device().files, { channel })
    const b = open(device().files, { channel })
    await a.sync()
    await b.sync()
    await a.commit(file('f1', 'notes'))
    expect(b.view().nodes.get('f1')?.name).toBe('notes')
    expect(plain(b.view())).toEqual(plain(a.view()))
  })
})

test('a channel message that is not a list of valid ops changes nothing, even when part of it is valid', async () => {
  const { device, open } = world()
  const channel = hub()
  const a = open(device().files, { channel })
  await a.sync()
  const before = a.view()
  const send = channel(a.libraryId() ?? '')
  const valid = [
    { s: '0000000000000010000writer01', e: 'folder', id: 'd1', g: 'born', v: 1 },
    { s: '0000000000000010000writer01', e: 'folder', id: 'd1', g: 'name', v: 'd1' },
    { s: '0000000000000010000writer01', e: 'folder', id: 'd1', g: 'parent', v: null },
  ]
  for (const message of [null, 'ops', { ops: valid }, [...valid, { ...valid[0], g: 'color' }], [...valid, { ...valid[1], v: '' }]]) {
    send.post(message as unknown as Op[])
  }
  expect(a.view()).toBe(before)
  send.post(valid as Op[])
  expect(a.view().nodes.get('d1')?.name).toBe('d1')
})

describe('the root', () => {
  test('two devices creating it at once adopt the stored one', async () => {
    const { device, open, bytes } = world()
    const gateA = gate(device().files, 'read', path => path === ROOT_PATH)
    const gateB = gate(device().files, 'read', path => path === ROOT_PATH)
    const a = open(gateA.files)
    const b = open(gateB.files)
    const syncs = Promise.all([a.sync(), b.sync()])
    await Promise.all([gateA.arrived, gateB.arrived])
    expect(gateA.writes).toContain(ROOT_PATH)
    expect(gateB.writes).toContain(ROOT_PATH)
    gateA.release()
    gateB.release()
    await syncs
    const stored = decodeRoot(bytes(ROOT_PATH) ?? new Uint8Array())
    expect(typeof stored === 'object' && stored.libraryId).toBe(a.libraryId())
    expect(b.libraryId()).toBe(a.libraryId())
  })

  test('a device that read its own root back before it was overwritten moves to the stored one', async () => {
    const { device, open, bytes } = world()
    const gateB = gate(device().files, 'write', path => path === ROOT_PATH)
    const a = open(device().files)
    const b = open(gateB.files)
    const syncB = b.sync()
    await gateB.arrived
    await a.sync()
    const first = a.libraryId()
    gateB.release()
    await syncB
    expect(b.libraryId()).not.toBe(first)
    await a.sync()
    const stored = decodeRoot(bytes(ROOT_PATH) ?? new Uint8Array())
    expect(typeof stored === 'object' && stored.libraryId).toBe(b.libraryId())
    expect(a.libraryId()).toBe(b.libraryId())
  })
})

test('a segment deleted between the listing and the read ends ready with the snapshot\'s state', async () => {
  const { device, open } = world()
  const deviceA = device()
  const a = open(deviceA.files, { writer: 'writerA01', compactAfter: 4 })
  await a.sync()
  for (let index = 0; index < 4; index++) await a.commit(folder(`d${index}`))
  const deviceC = device()
  let first = true
  const c = open({
    ...deviceC.files,
    list: async () => {
      const listing = await deviceC.files.list()
      if (first) {
        first = false
        await a.sync()
        await deviceA.files.remove(segmentPath('writerA01', 1))
      }
      return listing
    },
  })
  await c.sync()
  expect(c.status()).toBe('ready')
  expect(plain(c.view())).toEqual(plain(a.view()))
  expect(c.view().nodes.size).toBe(4)
})

test('reads root, snapshots, and segments concurrently in one parallel wave', async () => {
  const { device, open, paths } = world()
  const a = open(device().files, { writer: 'writerA01', compactAfter: 4 })
  const b = open(device().files, { writer: 'writerB01', compactAfter: 99 })
  await a.sync()
  await b.sync()
  await commitFolders(a, 'a', 4)
  await a.sync()
  await commitFolders(b, 'b', 2)
  expect(snaps(paths()).length).toBe(1)
  expect(logs(paths()).length).toBe(2)

  const raw = device().files
  let active = 0
  let maxActive = 0
  let releaseWave = () => {}
  const waveGate = new Promise<void>(resolve => {
    releaseWave = resolve
  })
  const started = new Set<string>()

  const c = open({
    ...raw,
    read: async path => {
      active++
      maxActive = Math.max(maxActive, active)
      started.add(path)
      if (started.size >= 4) releaseWave()
      await waveGate
      active--
      return raw.read(path)
    },
  })

  await c.sync()
  expect(maxActive).toBe(4)
  expect(c.status()).toBe('ready')
  expect(c.view().nodes.size).toBe(6)
})

test('missing parallel segment covered by loaded snapshot succeeds in 1 pass without re-listing', async () => {
  const { device, open, paths } = world()
  const held = gate(device().files, 'remove', path => path.startsWith(LOG_PREFIX))
  const a = open(held.files, { writer: 'writerA01', compactAfter: 4 })
  const b = open(device().files, { writer: 'writerB01', compactAfter: 99 })
  await a.sync()
  await b.sync()
  await commitFolders(b, 'b', 1)
  await a.sync()
  await commitFolders(a, 'a', 4)
  const syncA = a.sync()
  await held.arrived
  expect(snaps(paths()).length).toBe(1)

  const deletedSeg = segmentPath('writerB01', 1)
  expect(logs(paths())).toContain(deletedSeg)

  const deviceC = device()
  let listCalls = 0
  const c = open({
    ...deviceC.files,
    list: async () => {
      listCalls++
      const listing = await deviceC.files.list()
      await device().files.remove(deletedSeg)
      return listing
    },
    read: async path => {
      if (path.startsWith(SNAP_PREFIX)) await tick()
      return deviceC.files.read(path)
    },
  })

  await c.sync()
  expect(listCalls).toBe(1)
  expect(c.status()).toBe('ready')
  expect(c.view().nodes.size).toBe(5)
  held.release()
  await syncA
})

test('reads what a long job left beside the snapshot, not after it', async () => {
  const { device, open, paths } = world()
  const a = open(device().files, { writer: 'writerA01', compactAfter: 4 })
  const b = open(device().files, { writer: 'writerB01', compactAfter: 999 })
  await a.sync()
  await b.sync()
  await commitFolders(a, 'a', 4)
  await a.sync()
  await commitFolders(b, 'b', 99)
  expect(snaps(paths()).length).toBe(1)
  expect(logs(paths()).length).toBe(99)

  const raw = device().files
  let hasSnapshot = false
  let readBeside = 0
  const c = open({
    ...raw,
    read: async path => {
      if (path.startsWith(LOG_PREFIX) && !hasSnapshot) readBeside++
      const bytes = await raw.read(path)
      if (path.startsWith(SNAP_PREFIX)) {
        await tick()
        hasSnapshot = true
      }
      return bytes
    },
  })
  await c.sync()
  expect(readBeside).toBeGreaterThan(0)
  expect(c.view().nodes.size).toBe(103)
})

test('defers segment reads until after snapshots when more than 100 uncovered segments exist', async () => {
  const { device, open, paths } = world()
  const held = gate(device().files, 'remove', path => path.startsWith(LOG_PREFIX))
  const a = open(held.files, { writer: 'writerA01', compactAfter: 4 })
  const b = open(device().files, { writer: 'writerB01', compactAfter: 999 })
  await a.sync()
  await b.sync()
  await commitFolders(b, 'b', 101)
  const syncA = a.sync()
  await held.arrived
  expect(snaps(paths()).length).toBe(1)
  expect(logs(paths()).length).toBe(101)

  const raw = device().files
  let segmentReads = 0
  const c = open({
    ...raw,
    read: path => {
      if (path.startsWith(LOG_PREFIX)) segmentReads++
      return raw.read(path)
    },
  })

  await c.sync()
  expect(segmentReads).toBe(0)
  expect(c.status()).toBe('ready')
  expect(c.view().nodes.size).toBe(101)
  held.release()
  await syncA
})

test('an unsupported root settles in-flight snapshot and segment reads and absorbs nothing', async () => {
  const { device, open, paths } = world()
  const a = open(device().files, { writer: 'writerA01', compactAfter: 4 })
  const b = open(device().files, { writer: 'writerB01', compactAfter: 99 })
  await a.sync()
  await b.sync()
  await commitFolders(a, 'a', 4)
  await a.sync()
  await commitFolders(b, 'b', 1)
  expect(snaps(paths()).length).toBe(1)
  expect(logs(paths()).length).toBe(1)

  await device().files.write(ROOT_PATH, new TextEncoder().encode(JSON.stringify({ v: 99 })))

  const raw = device().files
  let rootRead = false
  let otherStarted = 0
  let otherSettled = 0
  let releaseOther = () => {}
  const otherGate = new Promise<void>(resolve => {
    releaseOther = resolve
  })
  let notifyOthersStarted = () => {}
  const bothOthersStarted = new Promise<void>(resolve => {
    notifyOthersStarted = resolve
  })

  const c = open({
    ...raw,
    read: async path => {
      if (path === ROOT_PATH) {
        rootRead = true
        return raw.read(path)
      }
      otherStarted++
      if (otherStarted === 2) notifyOthersStarted()
      await otherGate
      try {
        return await raw.read(path)
      } finally {
        otherSettled++
      }
    },
  })

  const syncing = c.sync()
  await bothOthersStarted
  expect(rootRead).toBe(true)
  await tick()
  expect(otherSettled).toBe(0)
  releaseOther()
  await syncing

  expect(otherSettled).toBe(2)
  expect(c.status()).toBe('unsupported')
  expect(c.libraryId()).toBe(null)
  expect(c.view().nodes.size).toBe(0)
})
