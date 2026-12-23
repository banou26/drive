// What a person keeps on storage of their own is not Drive's to lose. Three devices rename, move, copy, take over and delete
// the same files there in random order, each step cut into the others, while the person changes them with other apps too.
// In the end the newest version of each file that nobody deleted is somewhere, and shown, and every file of Drive opens,
// but for one that a device made of a listed file in the moment in which another removed or moved that.
import type { Listed } from '../../src/app/listed'
import type { Backend } from '../../src/backends/port'
import type { Draft } from '../../src/domain/ops'
import type { Content, Id, Replica } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { moveByCopy } from '../../src/backends/raw/move'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { purgeTrash } from '../../src/transfer/purge'
import { listedOn } from '../app/listed-rig'
import { folder } from '../library/helpers'
import { drawing, turns } from './random'
import { dav, pathsOf, storageWorld, textAt } from './storage-rig'

const HISTORIES = 30
const STEPS = 60
const MINUTE = 60_000
const PLACES = ['', 'trip/', 'trip/old/'].flatMap(at => ['a.txt', 'b.txt', 'c.txt'].map(name => `${at}${name}`))
const UNTOUCHED = 'still/here.txt'

/** Two devices can do things that are fewer steps apart than this without knowing of each other. */
const MOMENT = 5

const history = async (seed: number): Promise<string[]> => {
  const { next, pick, slow } = drawing(seed)
  let step = 0
  /** When Drive last removed a copy of its own from a place, and when each content came to have one there. */
  const removedAt = new Map<string, number>()
  const namedAt = new Map<string, number>()
  const slowly = (backend: Backend): Backend => {
    const { crawl, move } = backend
    return {
      ...backend,
      put: slow(backend.put),
      remove: slow((replica, sha256) => {
        removedAt.set(`${replica.backendId} ${replica.locator}`, step)
        return backend.remove(replica, sha256)
      }),
      ...(move ? { move: slow(move) } : {}),
      ...(crawl ? { crawl: { list: slow(crawl.list), open: slow(crawl.open), move: slow(crawl.move), copy: slow(crawl.copy), remove: slow(crawl.remove) } } : {}),
    }
  }

  /** By their length, which no two share, so it tells what a listed file or a content is about. */
  const texts = new Map<number, string>()
  const deleted = new Set<string>()
  /** Those that were written over, moved or deleted where another device may have made a file of Drive of them that moment. */
  const taken = new Set<string>()
  const sizes = new Map<Id, number>()
  const versions = new Map<Id, Set<number>>()
  const purged = new Set<Id>()
  /** Notes which texts a file of Drive has had, and when each copy was named. */
  const note = (drafts: readonly Draft[]) => {
    for (const draft of drafts) {
      if (draft.e === 'content' && draft.g === 'blob') sizes.set(draft.id, draft.v.size)
      if (draft.e === 'content' && draft.g === 'replica' && draft.v) namedAt.set(`${draft.id} ${draft.k} ${draft.v.locator}`, step)
      if (draft.e !== 'file' || draft.g !== 'body') continue
      versions.set(draft.id, (versions.get(draft.id) ?? new Set()).add(sizes.get(draft.v.contentId) ?? 0))
    }
  }

  const w = storageWorld()
  const boxes: Id[] = []
  /** What another app does: it writes a new text to `path`, or takes away what is there. */
  const outside = (box: Id, path: string, bytes: Uint8Array | null = null) => {
    const store = w.storeOf(box)
    const before = textAt(store, path)
    if (before !== null) taken.add(before)
    if (bytes) store.objects.set(path, { bytes, modified: w.server.time() })
    else store.objects.delete(path)
    return before
  }
  const newText = () => {
    const text = String(texts.size + 1).padEnd(texts.size + 4, '.')
    texts.set(text.length, text)
    return new TextEncoder().encode(text)
  }
  const overwrite = (box: Id, path: string) => {
    const before = outside(box, path, newText())
    if (before !== null) deleted.add(before)
  }

  const sit = async () => {
    const d = await w.device({
      files: files => ({ ...files, list: slow(files.list), read: slow(files.read), write: slow(files.write) }),
      // More than anything takes here.
      settle: () => turns(500),
    })
    for (const id of [FKN_BACKEND, ...boxes]) d.wraps.set(id, slowly)
    const { commit } = d.library
    d.library.commit = drafts => {
      note(drafts)
      return commit(drafts)
    }
    return { d, ...listedOn(w, d) }
  }
  type Seat = Awaited<ReturnType<typeof sit>>

  const first = await sit()
  boxes.push(await first.d.storage.add(dav('Box', next() < 0.3, next() < 0.5)), await first.d.storage.add(dav('Nas', false)))
  for (const id of boxes) {
    first.d.wraps.set(id, slowly)
    const { store } = w.storeOf(id)
    // S3 and a folder on this device move a file in several steps. Nothing comes between its last look at the file and the removal.
    const size = (path: string) => turns(next() * 8).then(() => store.size(path))
    if (next() < 0.5) Object.assign(store, { move: moveByCopy({ size, copy: slow(store.copy), remove: store.remove }) })
    for (const path of [UNTOUCHED, ...PLACES]) if (path === UNTOUCHED || next() < 0.7) overwrite(id, path)
  }
  if (next() < 0.4) await first.d.storage.setPrimary(boxes[0]!)
  await first.d.library.commit(folder('mine', 'Mine'))
  const seats = [first, await sit(), await sit()]
  for (const { crawl } of seats) await crawl.refresh()

  const running: Promise<unknown>[] = []
  const later = (work: Promise<unknown>) => void running.push(work.catch(() => {}))
  const fileOf = ({ d }: Seat) => pick([...d.library.view().nodes.values()].filter(isFile))
  const listing = ({ crawl }: Seat) => [...crawl.view().byBackend.values()].flatMap(({ backendId, entries }) => entries.map(file => ({ backendId, ...file })))
  /** One or two of the files and folders that this device lists. `gone` hears of the texts when they do not stay where they are. */
  const some = (seat: Seat, gone?: Set<string>): Listed[] => {
    const files = listing(seat).filter(({ path }) => path !== UNTOUCHED)
    if (files.length === 0) return []
    return Array.from({ length: next() < 0.7 ? 1 : 2 }, () => {
      const { backendId, path } = pick(files)
      const at = path.lastIndexOf('/')
      const item = at > 0 && next() < 0.2 ? { backendId, path: path.slice(0, at), folder: true } : { backendId, path, folder: false }
      const isIn = (file: { backendId: Id, path: string }) => file.backendId === backendId && (item.folder ? file.path.startsWith(`${item.path}/`) : file.path === path)
      for (const { size } of gone ? files.filter(isIn) : []) gone?.add(texts.get(size) ?? '')
      return item
    })
  }

  const steps: Array<(seat: Seat, index: number) => unknown> = [
    seat => later(seat.listed.rename(some(seat, taken), pick(['a.txt', 'b.txt', 'c.txt', 'trip']))),
    seat => later(seat.listed.move(some(seat, taken), { path: pick(['', 'trip', 'trip/old']) })),
    seat => {
      const isThereToo = listing(seat).some(({ path }) => path.startsWith('Mine/'))
      later(seat.listed.move(some(seat, isThereToo ? taken : undefined), { path: 'Mine', id: 'mine' }))
    },
    seat => later(seat.listed.take(some(seat), { starred: true })),
    seat => {
      const [item] = some(seat).filter(each => !each.folder)
      if (item) later(seat.listed.copy(item))
    },
    seat => {
      later(seat.listed.remove(some(seat, deleted)))
      for (const text of deleted) taken.add(text)
    },
    () => overwrite(pick(boxes), pick(PLACES)),
    () => {
      const box = pick(boxes)
      const [from, to] = [pick(PLACES), pick(PLACES)]
      const { objects } = w.storeOf(box)
      const file = objects.get(from)
      if (!file || objects.has(to)) return
      outside(box, from)
      objects.set(to, file)
    },
    () => {
      const before = outside(pick(boxes), pick(PLACES))
      if (before !== null) deleted.add(before)
    },
    seat => {
      const node = fileOf(seat)
      if (node) later(seat.d.library.commit([{ e: 'file', id: node.id, g: 'name', v: pick(['a.txt', 'b.txt', 'c.txt']) }]))
    },
    seat => {
      const node = fileOf(seat)
      if (node) later(seat.listed.duplicate(node.id))
    },
    seat => {
      const node = fileOf(seat)
      if (!node) return
      purged.add(node.id)
      later(seat.d.library.commit([{ e: 'file', id: node.id, g: 'trash', v: 1 }]).then(() => purgeTrash(seat.d.parts, [node.id])))
    },
    seat => {
      const node = fileOf(seat)
      if (node) later(seat.providers.set(node.id, pick([FKN_BACKEND, ...boxes]), next() < 0.5))
    },
    ({ d }) => later(next() < 0.5 ? d.storage.setPrimary(pick([FKN_BACKEND, ...boxes])) : d.storage.setMirror(pick(boxes), next() < 0.5)),
    ({ d }) => later(d.storage.evacuate(pick([FKN_BACKEND, ...boxes]))),
    ({ d }) => later(d.pass()),
    ({ d }) => later(d.pass()),
    ({ d }) => later(d.library.sync()),
    ({ crawl }) => later(crawl.refresh(pick(boxes))),
    ({ crawl }) => later(crawl.refresh(pick(boxes))),
    () => w.server.advance(pick([300, 1_100, 5_000, 6 * MINUTE, 60 * MINUTE])),
    () => {
      const { state } = w.storeOf(pick(boxes))
      state.fail = state.fail ? null : 'unavailable'
    },
    async ({ d, crawl }, index) => {
      d.reconciler().close()
      d.library.close()
      crawl.close()
      seats[index] = await sit()
      await seats[index].crawl.load()
    },
  ]
  for (; step < STEPS; step++) {
    const index = Math.floor(next() * seats.length)
    await pick(steps)(seats[index]!, index)
    await turns(next() * 12)
  }

  // Everything is back, and every device goes on until nothing is left to do.
  for (const id of boxes) w.storeOf(id).state.fail = null
  for (let round = 0; round < 6; round++) {
    step += MOMENT
    await w.server.advance(65 * MINUTE)
    for (const { d, crawl } of seats) {
      await d.library.sync()
      await crawl.refresh()
      await d.pass()
    }
  }
  await Promise.all(running)
  const { d, crawl } = seats[0]!
  await d.library.sync()
  await crawl.refresh()

  const problems: string[] = []
  const view = d.library.view()
  const on = new Map(boxes.map(id => [id, new Map(pathsOf(w.storeOf(id)).map(path => [path, textAt(w.storeOf(id), path)]))]))
  const contents = [...view.nodes.values()].filter(isFile).flatMap(({ contentId }) => view.contents.get(contentId) ?? [])
  const textOf = async (replica: Replica, key: string): Promise<string | null | undefined> => (replica.backendId === FKN_BACKEND || replica.encrypted
    ? d.backends().get(replica.backendId)?.open(replica, key).then(source => new Response(source.read(0, source.size)).text(), () => null)
    : on.get(replica.backendId)?.get(replica.locator))
  const held = await Promise.all(contents.map(async content => ({
    content, there: await Promise.all(content.replicas.map(replica => textOf(replica, replica.key ?? content.key))),
  })))
  // A file can be made one of Drive in the moment in which another device removes it there, as a copy of its own.
  const isSameMoment = ({ id, replicas }: Content) => replicas.some(({ backendId, locator }) => {
    const [named, removed] = [namedAt.get(`${id} ${backendId} ${locator}`), removedAt.get(`${backendId} ${locator}`)]
    return named !== undefined && removed !== undefined && Math.abs(named - removed) < MOMENT
  })
  for (const { content, there } of held) {
    const text = texts.get(content.size) ?? ''
    if (!there.includes(text) && !taken.has(text) && !isSameMoment(content)) problems.push(`history ${seed}: "${text}" is a file of Drive that does not open`)
  }
  for (const id of purged) for (const size of versions.get(id) ?? []) deleted.add(texts.get(size) ?? '')
  const everywhere = new Set([...[...on.values()].flatMap(files => [...files.values()]), ...held.flatMap(({ there }) => there)])
  const shown = new Set([...listing(seats[0]!).map(({ size }) => texts.get(size)), ...contents.map(({ size }) => texts.get(size))])
  // One that another app wrote over a copy of a file with others is not looked at.
  const beside = new Set(contents.filter(({ replicas }) => replicas.length > 1).flatMap(({ replicas }) => replicas.map(({ backendId, locator }) => on.get(backendId)?.get(locator))))
  for (const text of texts.values()) {
    if (deleted.has(text)) continue
    if (!everywhere.has(text)) problems.push(`history ${seed}: "${text}" is nowhere`)
    else if (!shown.has(text) && !beside.has(text)) problems.push(`history ${seed}: "${text}" is not shown`)
  }
  for (const [id, files] of on) if (files.get(UNTOUCHED) === undefined) problems.push(`history ${seed}: ${UNTOUCHED} left ${id}`)
  return problems
}

test(`nothing a person has on their own storage is lost in ${HISTORIES} random histories of three devices and other apps`, { timeout: 120_000 }, async () => {
  const problems: string[] = []
  for (let seed = 1; seed <= HISTORIES; seed++) problems.push(...await history(seed))
  expect(problems).toEqual([])
})
