// A tab knows of another's photos only once they are saved, so two that import at once would store the same ones twice.
import type { Platform } from '../../src/platform/port'
import type { JobStore } from '../../src/transfer/journal'

import { expect, test } from 'vite-plus/test'

import { createMemoryJobStore } from '../../src/transfer/journal'
import { folder, tick, webLocks, world } from '../library/helpers'
import { file, named, phases, picked, rig, until } from './helpers'
import { bytesOf, photos, service } from './import-rig'

/** Two tabs of one browser, each with a service of its own that answers nothing by itself. */
const tabs = async (failures = 0) => {
  const shared = world()
  const locks = webLocks()
  const journal = createMemoryJobStore()
  const alive = new Set<string>()
  const open = async (tabId: string, store: JobStore = journal, files?: (files: Platform['files']) => Platform['files']) => {
    alive.add(tabId)
    const presence = { hold: () => {}, alive: async (tab: string) => alive.has(tab) }
    const setup = await rig({ shared, tabId, journal: store, presence, files, failures: tabId === 'a' ? failures : 0, code: 'quota' })
    const from = service()
    const uploads = setup.start({
      remote: from.remote,
      importLock: run => locks.run('import', run),
      recoverLock: run => locks.tryRun('recover', run),
    })
    /** Answers the asks from `first` to `last`. */
    const give = async (first: number, last: number) => {
      for (let index = first; index <= last; index++) {
        const ask = await from.ask(index)
        ask.give(bytesOf(ask.key))
      }
    }
    const close = () => {
      alive.delete(tabId)
      uploads.close()
    }
    /** Ends its session, while its page stays open. */
    const signOut = () => {
      uploads.close()
      setup.library.close()
    }
    return { ...setup, from, uploads, give, close, signOut }
  }
  return { shared, journal, open, a: await open('a'), b: await open('b') }
}

type Tab = Awaited<ReturnType<typeof tabs>>['a']

test('an import waits for that of another tab, and a file from this device does not', async () => {
  const { a, b } = await tabs()
  await a.uploads.add(photos(5), null)
  await a.from.ask(2)
  await b.uploads.add(photos(5), null)
  await b.uploads.add(picked([file('notes.txt')]), null)
  await until(b.uploads, () => phases(b.uploads)[5] === 'done')
  expect([a.from.keys(), b.from.keys()]).toEqual([['p0', 'p1', 'p2'], []])
})

test.for([
  ['has ended', 0, (tab: Tab) => tab.give(0, 2)],
  ['is paused', 0, async ({ from }: Tab) => {
    for (const index of [0, 1, 2]) (await from.ask(index)).refuse('signed-out')
  }],
  ['is out of room, with the photos in memory', 3, (tab: Tab) => tab.give(0, 2)],
  ['is cancelled', 0, async ({ uploads }: Tab) => uploads.cancelAll()],
  ['is over with its tab', 0, async ({ uploads }: Tab) => uploads.close()],
] as const)('it goes on once the other %s', async ([, failures, end]) => {
  const { a, b } = await tabs(failures)
  await a.uploads.add(photos(3), null)
  await a.from.ask(2)
  await b.uploads.add([...photos(3), ...photos(4).slice(3)], null)
  expect(b.from.keys()).toEqual([])
  await end(a)
  expect((await b.from.ask(0)).key).toBe(failures === 0 && phases(a.uploads)[0] === 'done' ? 'p3' : 'p0')
})

test('one that was out of room waits its turn again, though its photos are in memory', async () => {
  const { shared, a, b } = await tabs(3)
  await a.uploads.add(photos(3), null)
  await b.uploads.add(photos(3), null)
  await a.give(0, 2)
  await b.from.ask(2)
  a.uploads.resume()
  await a.uploads.add(picked([file('notes.txt')]), null)
  await until(a.uploads, () => phases(a.uploads)[3] === 'done')
  expect(phases(a.uploads)).toEqual(['queued', 'queued', 'queued', 'done'])
  await b.give(0, 2)
  await until(a.uploads, () => phases(a.uploads).every(phase => phase === 'done'))
  const stored = await shared.look()
  expect(['p0.png', 'p1.png', 'p2.png'].map(name => named(stored, name).length)).toEqual([1, 1, 1])
})

test.for([
  ['closed', ({ close }: Tab) => close()],
  ['was signed out', ({ signOut }: Tab) => signOut()],
] as const)('what a tab had stored and not saved as it %s is saved by the next one, which does not fetch it again', async ([, end]) => {
  const { shared, a, b } = await tabs()
  await a.library.commit(folder('photos', 'Photos'))
  await b.library.sync()
  const release = a.platform.hold('files.write')
  await a.uploads.add(photos(3), null)
  await a.give(0, 2)
  await until(a.uploads, () => phases(a.uploads).every(phase => phase === 'stored'))
  await b.uploads.add(photos(4), null)
  end(a)
  expect((await b.from.ask(0)).key).toBe('p3')
  await b.give(0, 0)
  await until(b.uploads, () => phases(b.uploads).every(phase => phase === 'done'))
  release()
  const stored = await shared.look()
  expect(['p0.png', 'p1.png', 'p2.png', 'p3.png'].map(name => named(stored, name).length)).toEqual([1, 1, 1, 1])
})

test('what its own tab, back again, saves at the moment the next one begins its turn is not fetched again either', async () => {
  const { shared, journal, open, a } = await tabs()
  await a.library.commit(folder('photos', 'Photos'))
  a.platform.hold('files.write')
  await a.uploads.add(photos(3), null)
  await a.give(0, 2)
  await until(a.uploads, () => phases(a.uploads).every(phase => phase === 'stored'))
  const next = await open('next', {
    ...journal,
    all: async () => {
      const back = await open('a')
      await back.uploads.recover()
      await until(back.uploads, () => phases(back.uploads).every(phase => phase === 'done'))
      return journal.all()
    },
  })
  await next.uploads.add(photos(4), null)
  a.signOut()
  expect((await next.from.ask(0)).key).toBe('p3')
  await next.give(0, 0)
  await until(next.uploads, () => phases(next.uploads).every(phase => phase === 'done'))
  const stored = await shared.look()
  expect(['p0.png', 'p1.png', 'p2.png', 'p3.png'].map(name => named(stored, name).length)).toEqual([1, 1, 1, 1])
})

test('what a sync takes over while the turn that found it too still reads the library is there once, and the turn ends', async () => {
  const { journal, open, a } = await tabs()
  await a.library.commit(folder('photos', 'Photos'))
  a.platform.hold('files.write')
  await a.uploads.add(photos(3), null)
  await a.give(0, 2)
  await until(a.uploads, () => phases(a.uploads).every(phase => phase === 'stored'))
  let reading = async () => {}
  const next = await open('next', journal, files => ({ ...files, list: () => reading().then(files.list) }))
  await next.uploads.add(photos(4), null)
  reading = async () => {
    reading = async () => {}
    await next.uploads.recover()
    await until(next.uploads, () => phases(next.uploads).filter(phase => phase === 'done').length >= 3)
  }
  a.close()
  await next.give(0, 0)
  await until(next.uploads, () => phases(next.uploads).every(phase => phase === 'done'))
  expect([next.from.keys(), phases(next.uploads).length]).toEqual([['p3'], 7])
})

test('a turn that begins while the library cannot be read is asked for again with the next sync', async () => {
  const setup = await rig()
  const from = service()
  const uploads = setup.start({ remote: from.remote, importLock: run => run() })
  setup.platform.failNext('files.list', 'unavailable')
  await uploads.add(photos(1), null)
  await tick()
  expect(from.keys()).toEqual([])
  await uploads.recover()
  expect((await from.ask(0)).key).toBe('p0')
})

test('a turn the browser refuses is asked for again with the next import', async () => {
  const setup = await rig()
  const from = service()
  let asked = 0
  const uploads = setup.start({ remote: from.remote, importLock: run => (asked++ === 0 ? Promise.reject(new Error('Refused.')) : run()) })
  await uploads.add(photos(1), null)
  await uploads.add(photos(2).slice(1), null)
  expect((await from.ask(0)).key).toBe('p0')
})
