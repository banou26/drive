// A head pointer written late once replaced a newer one after its segments were deleted, so snapshots only add files now.
import { describe, expect, test } from 'vite-plus/test'

import { LOG_PREFIX, SNAP_PREFIX } from '../../src/domain/ops'
import { commitFolders, folder, gate, logs, plain, snaps, world } from './helpers'

describe('compaction', () => {
  test('writes one snapshot after compactAfter segments and deletes what it covers in the same pass', async () => {
    const { device, open, look, paths } = world()
    const held = gate(device().files, 'remove', path => path.startsWith(LOG_PREFIX))
    const a = open(held.files, { compactAfter: 4 })
    await a.sync()
    await commitFolders(a, 'x', 4)
    const syncA = a.sync()
    await held.arrived
    expect(snaps(paths()).length).toBe(1)
    expect(logs(paths()).length).toBe(4)
    expect(plain((await look()).view())).toEqual(plain(a.view()))
    held.release()
    await syncA
    expect(logs(paths())).toEqual([])
    expect(snaps(paths()).length).toBe(1)
    expect(plain((await look()).view())).toEqual(plain(a.view()))

    await commitFolders(a, 'y', 4)
    await a.sync()
    expect(logs(paths())).toEqual([])
    expect(snaps(paths()).length).toBe(1)
    const later = await look()
    expect(plain(later.view())).toEqual(plain(a.view()))
    expect(later.view().nodes.size).toBe(8)
  })

  test('a snapshot of the last two minutes is replaced after 100 segments, an older one after 12', async () => {
    const { server, device, open, paths } = world()
    const a = open(device().files)
    const stored = async (prefix: string, count: number) => {
      await commitFolders(a, prefix, count)
      await a.sync()
      return { snapshots: snaps(paths()), segments: logs(paths()).length }
    }
    await a.sync()
    expect(await stored('a', 11)).toEqual({ snapshots: [], segments: 11 })
    const { snapshots: first, segments } = await stored('b', 1)
    expect([first.length, segments]).toEqual([1, 0])
    expect(await stored('c', 99)).toEqual({ snapshots: first, segments: 99 })
    const { snapshots: second } = await stored('d', 1)
    expect(second).not.toEqual(first)
    expect(await stored('e', 12)).toEqual({ snapshots: second, segments: 12 })
    server.advance(120_000)
    const { snapshots: third, segments: left } = await stored('f', 0)
    expect([third.length, left]).toEqual([1, 0])
    expect(third).not.toEqual(second)

    // With a clock that is an hour behind, no snapshot looks recent.
    const b = open(device().files, { now: () => server.time() - 3_600_000 })
    await b.sync()
    await commitFolders(b, 'g', 12)
    await b.sync()
    expect(logs(paths())).toEqual([])
  })

  test.for(['a', 'b'] as const)('two devices compacting at once keep every op when %s lands last', async last => {
    const { device, open, look, paths } = world()
    const gateA = gate(device().files, 'write', path => path.startsWith(SNAP_PREFIX))
    const gateB = gate(device().files, 'write', path => path.startsWith(SNAP_PREFIX))
    const a = open(gateA.files, { compactAfter: 4 })
    const b = open(gateB.files, { compactAfter: 4 })
    await a.sync()
    await b.sync()
    await commitFolders(a, 'a', 2)
    await commitFolders(b, 'b', 2)
    const syncA = a.sync()
    await gateA.arrived
    await b.commit(folder('late'))
    const syncB = b.sync()
    await gateB.arrived
    const [firstGate, firstSync, secondGate, secondSync] = last === 'b'
      ? [gateA, syncA, gateB, syncB]
      : [gateB, syncB, gateA, syncA]
    firstGate.release()
    await firstSync
    secondGate.release()
    await secondSync
    expect(snaps(paths()).length).toBe(2)
    const both = await look()
    expect(both.view().nodes.size).toBe(5)
    expect(plain(both.view())).toEqual(plain(b.view()))

    await a.sync()
    await b.sync()
    expect(snaps(paths())).toEqual(gateB.writes.filter(path => path.startsWith(SNAP_PREFIX)))
    expect(plain(a.view())).toEqual(plain(b.view()))
    const later = await look()
    expect(later.view().nodes.size).toBe(5)
    expect(plain(later.view())).toEqual(plain(a.view()))
  })

  test('two snapshots where neither dominates both stay, and a new device has the ops of both', async () => {
    const { device, open, look, paths } = world()
    const gateA = gate(device().files, 'read', path => path.startsWith(`${LOG_PREFIX}writerB01/`))
    const gateB = gate(device().files, 'read', path => path.startsWith(`${LOG_PREFIX}writerA01/`))
    const a = open(gateA.files, { writer: 'writerA01', compactAfter: 4 })
    const b = open(gateB.files, { writer: 'writerB01', compactAfter: 4 })
    await a.sync()
    await b.sync()
    await commitFolders(a, 'a', 2)
    await commitFolders(b, 'b', 2)
    const syncs = Promise.all([a.sync(), b.sync()])
    await Promise.all([gateA.arrived, gateB.arrived])
    await a.commit(folder('a-late'))
    await b.commit(folder('b-late'))
    gateA.release()
    gateB.release()
    await syncs
    expect(snaps(paths()).length).toBe(2)
    expect((await look()).view().nodes.size).toBe(6)

    await a.sync()
    await b.sync()
    expect(snaps(paths()).length).toBe(2)
    expect(logs(paths())).toEqual([])
    const later = await look()
    expect(later.view().nodes.size).toBe(6)
    expect(plain(later.view())).toEqual(plain(a.view()))
    expect(plain(b.view())).toEqual(plain(a.view()))
  })

  test('a snapshot written late, after another device compacted further and cleaned up, loses nothing', async () => {
    const { device, open, look, paths } = world()
    const gateB = gate(device().files, 'write', path => path.startsWith(SNAP_PREFIX))
    const a = open(device().files, { compactAfter: 4 })
    const b = open(gateB.files, { compactAfter: 4 })
    await a.sync()
    await b.sync()
    await commitFolders(a, 'x', 4)
    const syncB = b.sync()
    await gateB.arrived
    await commitFolders(a, 'y', 4)
    await a.sync()
    expect(logs(paths())).toEqual([])
    const newest = snaps(paths())
    expect(newest.length).toBe(1)
    gateB.release()
    await syncB
    expect(snaps(paths()).length).toBe(2)
    const late = await look()
    expect(late.view().nodes.size).toBe(8)
    expect(plain(late.view())).toEqual(plain(a.view()))

    await b.sync()
    expect(snaps(paths())).toEqual(newest)
    const later = await look()
    expect(later.view().nodes.size).toBe(8)
    expect(plain(later.view())).toEqual(plain(a.view()))
  })

  test('no snapshot is written while a batch of this device is not stored yet', async () => {
    const { device, open, look, paths } = world()
    const files = device().files
    let refuse = true
    const a = open({
      ...files,
      write: (path, data) =>
        refuse && path.startsWith(LOG_PREFIX) ? Promise.reject(new Error('refused')) : files.write(path, data),
    }, { compactAfter: 2 })
    const b = open(device().files, { compactAfter: 99 })
    await a.sync()
    await b.sync()
    await commitFolders(b, 'b', 2)
    const mine = a.commit(folder('mine'))
    await a.sync()
    expect(a.pending()).toBe(true)
    expect(snaps(paths())).toEqual([])
    expect((await look()).view().nodes.size).toBe(2)

    refuse = false
    await a.sync()
    await mine
    await a.sync()
    expect(snaps(paths()).length).toBe(1)
    expect((await look()).view().nodes.size).toBe(3)
  })

  test('a snapshot whose write was refused is not recorded, and nothing is deleted on that pass', async () => {
    const { device, open, paths } = world()
    const deviceA = device()
    const a = open(deviceA.files, { compactAfter: 4 })
    await a.sync()
    await commitFolders(a, 'x', 4)
    const before = paths()
    deviceA.failNext('files.write', 'quota')
    await a.sync()
    expect(paths()).toEqual(before)
    await a.sync()
    expect(snaps(paths()).length).toBe(1)
    expect(logs(paths())).toEqual([])
  })

  test('a listing that misses a snapshot never lets a compactor claim the segments it did not read', async () => {
    const { device, open, look } = world()
    const a = open(device().files, { writer: 'writerA01', compactAfter: 4 })
    await a.sync()
    await commitFolders(a, 'x', 4)
    await a.sync()
    await commitFolders(a, 'y', 4)
    const deviceC = device()
    let hide = true
    const c = open({
      ...deviceC.files,
      list: async () => {
        const listing = await deviceC.files.list()
        if (!hide) return listing
        hide = false
        return listing.filter(entry => !entry.path.startsWith(SNAP_PREFIX))
      },
    }, { compactAfter: 4 })
    await c.sync()
    expect(c.view().nodes.size).toBe(4)
    await a.sync()
    const later = await look()
    expect(later.view().nodes.size).toBe(8)
    expect(plain(later.view())).toEqual(plain(a.view()))
  })
})
