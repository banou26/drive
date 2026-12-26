// Whether FKN's own storage answers is asked through the session, which hides that answer from everything else.
import { afterEach, expect, test, vi } from 'vite-plus/test'

import { createSession } from '../../src/app/session'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { fakeMedia } from '../media/fake'
import { atRest, file, phases, picked, until } from '../transfer/helpers'

afterEach(() => {
  vi.useRealTimers()
})

test('a page only announces itself once it holds its lock, and signing out releases it', async () => {
  const server = createFakeServer()
  const device = createFakePlatform(server, { account: 'alice' })
  const lock = Promise.withResolvers<boolean>()
  const release = vi.fn()
  const store = createMemoryJobStore()
  const read = vi.spyOn(store, 'all')
  const session = createSession({
    platform: device,
    account: (await device.account.info())!,
    now: server.time,
    origin: 'https://drive.example',
    tabId: 'hidden',
    inBackground: true,
    presence: { hold: () => ({ ready: lock.promise, release }), alive: async () => false },
    jobs: () => store,
    media: fakeMedia(),
  })
  await session.library.sync()
  expect(session.library.status()).toBe('ready')
  expect(read).not.toHaveBeenCalled()
  lock.resolve(true)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  session.close()
  expect(release).toHaveBeenCalledTimes(1)
})

test('files for FKN storage wait while FKN does not answer, and go on by themselves once it does', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] })
  const server = createFakeServer()
  const device = createFakePlatform(server, { account: 'alice' })
  let isAway = false
  const overNetwork = <Given extends unknown[], Answer>(ask: (...given: Given) => Promise<Answer>) => (...given: Given) =>
    isAway ? Promise.reject(platformError('unavailable', 'No network.')) : ask(...given)
  const { library, uploads, close } = createSession({
    platform: {
      ...device,
      files: { ...device.files, quota: overNetwork(device.files.quota) },
      objects: { ...device.objects, put: overNetwork(device.objects.put) },
    },
    account: { id: 'alice', name: 'alice', image: null, premium: false, premiumUntil: null },
    now: server.time,
    origin: 'https://drive.example',
    tabId: 'tab',
    presence: { hold: () => {}, alive: async () => false },
    jobs: createMemoryJobStore,
    media: fakeMedia(),
  })
  await library.sync()
  isAway = true
  await uploads.add(picked(['a.txt', 'b.txt', 'c.txt', 'd.txt'].map(name => file(name))), null)
  await atRest(uploads)
  expect(uploads.view()).toMatchObject({ pause: 'away', jobs: Array.from({ length: 4 }, () => ({ phase: 'queued', attempts: 0 })) })
  // Without a folder FKN Desktop goes by the calls it sees, and restarts into an update when there are none.
  expect(device.idleSaid()).toEqual([false])
  isAway = false
  await vi.advanceTimersByTimeAsync(5_000)
  await until(uploads, () => phases(uploads).every(phase => phase === 'done'))
  expect(device.idleSaid()).toEqual([false, undefined])
  close()
})
