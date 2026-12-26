// What a browser keeps of a storage's sign-in outlives the version that wrote it, and says something of a person: a mark
// from before the account was kept must still count as signed in, and what tells the account must go with its storage.
import type { Platform } from '../../src/platform/port'

import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'

import { createApp } from '../../src/app/app'
import { seen } from '../../src/app/browser'
import { createSiteSession } from '../../src/backends/site/session'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { MEMORY_PROVIDER } from '../backends/site/memory-provider'
import { mount } from '../backends/site/rig'
import { createFakeFrames } from '../fake/frames'
import { createMemoryService, SERVICE_ORIGIN } from '../fake/memory-service'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { until } from '../library/helpers'
import { fakeMedia } from '../media/fake'

const HASH = /^[\w-]{43}$/

const kept = new Map<string, string>()

beforeEach(() => {
  kept.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test('a mark from before the account was kept reads as signed in, and gives way to the account at the first use', async () => {
  kept.set('drive:site:s1', '1')
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: service.fetch })
  const open = (id: string) =>
    createSiteSession({ frames: fake.frames, mount, provider: MEMORY_PROVIDER, config: { jar: 'persistent', folder: 'Drive', id }, seen: seen(id) })
  const [before, never] = [open('s1'), open('s2')]
  expect([before.status(), before.seen(), never.status(), never.seen()]).toEqual(['unknown', true, 'signed-out', false])
  await before.call('size', ['a.txt'])
  expect([...kept]).toEqual([['drive:site:s1', expect.stringMatching(HASH)]])
  await before.signOut()
  expect([...kept]).toEqual([])
  before.close()
  never.close()
})

test('a browser that keeps nothing reads as never signed in, and fails no sign-in', () => {
  const refuse = () => {
    throw new DOMException('Not here.', 'SecurityError')
  }
  vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
  const mark = seen('s1')
  mark.set('mark')
  mark.set(null)
  expect(mark.get()).toBe(null)
})

test('a storage that is removed takes what the browser kept of its account with it', async () => {
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: service.fetch })
  const device: Platform = createFakePlatform(createFakeServer(), { account: 'alice', frames: fake.frames })
  const app = createApp(device, {
    now: Date.now,
    origin: 'https://drive.example',
    tabId: 'tab-a',
    presence: { hold: () => {}, alive: async () => false },
    jobs: createMemoryJobStore,
    media: fakeMedia(),
    mount,
    seen,
    providers: new Map([[MEMORY_PROVIDER.id, MEMORY_PROVIDER]]),
  })
  await vi.waitUntil(() => app.state().session !== null)
  const { library, storage } = app.state().session!
  await until(library, () => library.status() === 'ready')
  const add = () => storage.add({ kind: 'site', name: 'Files', provider: 'memory', jar: 'persistent', folder: 'Drive', encrypted: true, mirror: false })
  const [gone, stays] = [await add(), await add()]
  expect([await storage.signIn(gone), await storage.signIn(stays)]).toEqual(['authed', 'authed'])
  // One account, told apart by the storage's id, so the two marks do not say it is the same one.
  expect([...kept.keys()].sort()).toEqual([`drive:site:${gone}`, `drive:site:${stays}`].sort())
  expect(new Set(kept.values()).size).toBe(2)
  await storage.remove(gone)
  expect([...kept]).toEqual([[`drive:site:${stays}`, expect.stringMatching(HASH)]])
  app.close()
  fake.closeAll()
})
