// A reader may already hold a segment whose write looked failed, so a retry must store the same bytes at the same seq.
import { expect, test } from 'vite-plus/test'

import { segmentPath } from '../../src/domain/ops'
import { decodeSegment } from '../../src/library/codec'
import { folder, gate, plain, world } from './helpers'

test('a failed flush is retried with its exact batch at seq 1, and a commit made meanwhile lands in seq 2', async () => {
  const { device, open, paths, bytes } = world()
  const deviceA = device()
  const gated = gate(deviceA.files, 'write', path => path === segmentPath('writerA01', 1))
  const a = open(gated.files, { writer: 'writerA01' })
  await a.sync()
  deviceA.failNext('files.write', 'unavailable')
  const first = a.commit(folder('d1'))
  await gated.arrived
  const second = a.commit(folder('d2'))
  gated.release()
  await first
  await second
  expect(gated.writes.filter(path => path === segmentPath('writerA01', 1)).length).toBe(2)
  const own = paths().filter(path => path.startsWith('v2/log/writerA01/'))
  expect(own).toEqual([segmentPath('writerA01', 1), segmentPath('writerA01', 2)])
  const one = await decodeSegment(bytes(segmentPath('writerA01', 1)) ?? new Uint8Array())
  const two = await decodeSegment(bytes(segmentPath('writerA01', 2)) ?? new Uint8Array())
  expect(typeof one === 'object' && one.ops.map(op => op.id)).toEqual(['d1', 'd1', 'd1'])
  expect(typeof two === 'object' && two.ops.map(op => op.id)).toEqual(['d2', 'd2', 'd2'])
  const b = open(device().files)
  await b.sync()
  expect(plain(b.view())).toEqual(plain(a.view()))
})

test('a commit of nothing resolves once all that was committed before is stored', async () => {
  const { device, open } = world()
  const gated = gate(device().files, 'write', path => path.startsWith('v2/log/'))
  const library = open(gated.files, { writer: 'writerA01' })
  await library.sync()
  await library.commit([])
  const seen: string[] = []
  const nothing = () => library.commit([]).then(() => seen.push(gated.writes.filter(path => path.startsWith('v2/log/')).join()))
  void library.commit(folder('d1'))
  const queued = nothing()
  await gated.arrived
  const flying = nothing()
  void library.commit(folder('d2'))
  const last = nothing()
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(seen).toEqual([])
  gated.release()
  await Promise.all([queued, flying, last])
  const [one, two] = [1, 2].map(seq => segmentPath('writerA01', seq))
  expect([seen[2], library.pending()]).toEqual([`${one},${two}`, false])
  library.close()
  await expect(library.commit([])).rejects.toThrow('closed')
})

test('a commit of 200,000 ops, as deleting that many files at once makes, is stored', async () => {
  const { device, open, bytes } = world()
  const library = open(device().files, { writer: 'writerA01' })
  await library.sync()
  await library.commit(Array.from({ length: 200_000 }, (_, index) => ({ e: 'file', id: `f${index}`, g: 'dead', v: true })))
  const stored = await decodeSegment(bytes(segmentPath('writerA01', 1)) ?? new Uint8Array())
  expect(typeof stored === 'object' && stored.ops.length).toBe(200_000)
})
