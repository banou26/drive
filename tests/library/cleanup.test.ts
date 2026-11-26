// Cleanup runs on many devices at once from listings that may be stale, so it may delete only what a loaded snapshot holds.
import { expect, test } from 'vite-plus/test'

import { SNAP_PREFIX } from '../../src/domain/ops'
import { decodeSnapshot } from '../../src/library/codec'
import { commitFolders, gate, logs, plain, snaps, world } from './helpers'

test('of two snapshots with equal covers, concurrent cleanups delete only the one with the smaller path', async () => {
  const { device, open, look, paths, bytes } = world()
  const a = open(device().files)
  await a.sync()
  await commitFolders(a, 'x', 4)
  const gateB = gate(device().files, 'write', path => path.startsWith(SNAP_PREFIX))
  const gateC = gate(device().files, 'write', path => path.startsWith(SNAP_PREFIX))
  const compactions = Promise.all([open(gateB.files, { compactAfter: 4 }).sync(), open(gateC.files, { compactAfter: 4 }).sync()])
  await Promise.all([gateB.arrived, gateC.arrived])
  gateB.release()
  gateC.release()
  await compactions
  const both = snaps(paths()).sort()
  expect(both.length).toBe(2)
  const covers = await Promise.all(both.map(async path => {
    const snapshot = await decodeSnapshot(bytes(path) ?? new Uint8Array())
    return typeof snapshot === 'object' ? snapshot.covers : snapshot
  }))
  expect(covers[0]).toEqual(covers[1])

  const removeD = gate(device().files, 'remove', path => path.startsWith(SNAP_PREFIX))
  const removeE = gate(device().files, 'remove', path => path.startsWith(SNAP_PREFIX))
  const cleanups = Promise.all([open(removeD.files).sync(), open(removeE.files).sync()])
  await Promise.all([removeD.arrived, removeE.arrived])
  removeD.release()
  removeE.release()
  await cleanups
  expect(snaps(paths())).toEqual([both[1]])
  const later = await look()
  expect(later.view().nodes.size).toBe(4)
  expect(plain(later.view())).toEqual(plain(a.view()))
})

test('a reader whose listing names a deleted segment and a deleted snapshot ends ready with every op', async () => {
  const { device, open, paths } = world()
  const a = open(device().files, { compactAfter: 4 })
  await a.sync()
  await commitFolders(a, 'x', 4)
  await a.sync()
  await commitFolders(a, 'y', 4)
  const deviceC = device()
  let stale: string[] = []
  const c = open({
    ...deviceC.files,
    list: async () => {
      const listing = await deviceC.files.list()
      if (stale.length > 0) return listing
      stale = listing.map(entry => entry.path)
      await a.sync()
      return listing
    },
  })
  await c.sync()
  expect(snaps(stale).filter(path => !paths().includes(path)).length).toBe(1)
  expect(logs(stale).filter(path => !paths().includes(path)).length).toBe(4)
  expect(c.status()).toBe('ready')
  expect(c.view().nodes.size).toBe(8)
  expect(plain(c.view())).toEqual(plain(a.view()))
})
