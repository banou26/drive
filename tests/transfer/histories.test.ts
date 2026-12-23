// Three devices upload, rename, delete, switch copies on and off, lose a storage and close their tabs in random order, each
// step cut into the others. Whatever happens, every file that was uploaded and that nobody deleted opens in the end, and
// every copy the library names holds its bytes.
import type { Backend } from '../../src/backends/port'
import type { JobStore } from '../../src/transfer/journal'

import { expect, test } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { purgeTrash } from '../../src/transfer/purge'
import { createUploads } from '../../src/transfer/uploads'
import { fakeMedia } from '../media/fake'
import { nobody, picked } from './helpers'
import { dav, storageWorld, textAt } from './storage-rig'

const HISTORIES = 30
const STEPS = 45
const MINUTE = 60_000

/** Numbers from 0 to 1 that only depend on `seed` (mulberry32). */
const numbers = (seed: number) => {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const turns = async (count: number) => {
  for (let turn = 0; turn < count; turn++) await new Promise(resolve => setImmediate(resolve))
}

const history = async (seed: number): Promise<string[]> => {
  const next = numbers(seed)
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T
  const slow = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    await turns(next() * 4)
    const answer = await call(...args)
    await turns(next() * 4)
    return answer
  }
  const slowly = (backend: Backend): Backend =>
    ({ ...backend, put: slow(backend.put), remove: slow(backend.remove), ...(backend.move ? { move: slow(backend.move) } : {}) })

  const w = storageWorld()
  const boxes: string[] = []
  const sit = async (journal: JobStore) => {
    const d = await w.device({
      files: files => ({ ...files, list: slow(files.list), read: slow(files.read), write: slow(files.write) }),
      // More than anything takes here.
      settle: () => turns(500),
    })
    for (const id of [FKN_BACKEND, ...boxes]) d.wraps.set(id, slowly)
    const uploads = createUploads({
      library: d.library, backends: d.backends, journal, tabId: `tab-${next()}`, presence: nobody,
      quota: () => null, refreshQuota: async () => {}, now: w.server.time, media: fakeMedia(),
    })
    return { d, uploads, journal }
  }
  type Seat = Awaited<ReturnType<typeof sit>>

  const first = await sit(createMemoryJobStore())
  boxes.push(await first.d.storage.add(dav('Box', false, true)), await first.d.storage.add(dav('Nas', false, next() < 0.5)))
  for (const id of boxes) first.d.wraps.set(id, slowly)
  if (next() < 0.6) await first.d.storage.setPrimary(boxes[0]!)
  const seats = [first, await sit(createMemoryJobStore()), await sit(createMemoryJobStore())]

  /** What was uploaded: every file has its own modification time, which is its place in here. */
  const texts: string[] = []
  const uploaded = new Map<string, string>()
  const deleted = new Set<string>()
  const running: Promise<unknown>[] = []
  const later = (work: Promise<unknown>) => void running.push(work.catch(() => {}))
  const note = ({ uploads }: Seat) => {
    for (const job of uploads.view().jobs) if (job.phase === 'done' && !job.duplicate) uploaded.set(job.nodeId, texts[job.modifiedAt] ?? '')
    uploads.clearFinished()
  }
  const fileOn = ({ d }: Seat) => pick([...d.library.view().nodes.values()].filter(isFile))

  const steps: Array<(seat: Seat, index: number) => unknown> = [
    ({ uploads }) => {
      const text = pick(['one', 'three', 'sixteen'])
      later(uploads.add(picked([new File([text], pick(['a.txt', 'b.txt', 'c.txt']), { lastModified: texts.push(text) - 1 })]), null))
    },
    seat => {
      const node = fileOn(seat)
      if (node) later(seat.d.library.commit([{ e: 'file', id: node.id, g: 'name', v: pick(['a.txt', 'b.txt', 'c.txt']) }]))
    },
    seat => {
      const node = fileOn(seat)
      if (!node) return
      deleted.add(node.id)
      later(seat.d.library.commit([{ e: 'file', id: node.id, g: 'trash', v: 1 }]).then(() => purgeTrash(seat.d.parts, [node.id])))
    },
    seat => {
      const node = fileOn(seat)
      if (node) later(createProviders(seat.d.parts).set(node.id, pick([FKN_BACKEND, ...boxes]), next() < 0.5))
    },
    ({ d }) => later(d.pass()),
    ({ d }) => later(d.library.sync()),
    () => w.server.advance(pick([300, 1_100, 5_000, 6 * MINUTE, 60 * MINUTE])),
    () => {
      const { state } = w.storeOf(pick(boxes))
      state.fail = state.fail ? null : 'unavailable'
    },
    async (seat, index) => {
      note(seat)
      seat.uploads.close()
      seat.d.reconciler().close()
      seat.d.library.close()
      seats[index] = await sit(seat.journal)
      await seats[index].uploads.recover()
    },
  ]
  for (let step = 0; step < STEPS; step++) {
    const index = Math.floor(next() * seats.length)
    await pick(steps)(seats[index]!, index)
    await turns(next() * 12)
    seats.forEach(note)
  }

  // Everything is back, and every device goes on until nothing is left to do.
  for (const id of boxes) w.storeOf(id).state.fail = null
  for (let round = 0; round < 8; round++) {
    for (const { uploads } of seats) {
      uploads.resume()
      for (const job of uploads.view().jobs) if (job.phase === 'failed') uploads.retry(job.id)
    }
    await new Promise(resolve => setTimeout(resolve, 8))
    await w.server.advance(65 * MINUTE)
    for (const seat of seats) {
      await seat.d.library.sync()
      await seat.d.pass()
      note(seat)
    }
  }
  await Promise.all(running)
  for (const { uploads } of seats) uploads.close()

  const { view } = await w.look()
  const problems: string[] = []
  for (const [id, text] of uploaded) {
    if (deleted.has(id)) continue
    const node = view().nodes.get(id)
    const content = node && isFile(node) ? view().contents.get(node.contentId) : undefined
    if (!content?.replicas.length) problems.push(`history ${seed}: a file with "${text}" has no copy`)
    for (const replica of content?.replicas ?? []) {
      const there = replica.backendId === FKN_BACKEND
        ? await first.d.fkn.open(replica, replica.key ?? content!.key).then(source => new Response(source.read(0, source.size)).text(), () => null)
        : textAt(w.storeOf(replica.backendId), replica.locator)
      if (there !== text) problems.push(`history ${seed}: "${text}" is not at ${replica.locator}, but ${JSON.stringify(there)}`)
    }
  }
  return problems
}

test(`no file is lost in ${HISTORIES} random histories of three devices`, { timeout: 120_000 }, async () => {
  const problems: string[] = []
  for (let seed = 1; seed <= HISTORIES; seed++) problems.push(...await history(seed))
  expect(problems).toEqual([])
})
