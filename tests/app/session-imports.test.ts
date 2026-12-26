// The import is made of parts that only the session joins: the queue asks Google Photos for a file, waits when Google
// signs the person out, and must go on by itself once they are back, in whichever tab is left.
import type { App } from '../../src/app/app'
import type { Seen } from '../../src/backends/site/session'
import type { Platform } from '../../src/platform/port'
import type { JobStore } from '../../src/transfer/journal'

import { afterEach, expect, test } from 'vite-plus/test'

import { createApp } from '../../src/app/app'
import { createSeen } from '../../src/backends/site/session'
import { timeline } from '../../src/domain/photos'
import { isFile } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { mount } from '../backends/site/rig'
import { createFakeFrames } from '../fake/frames'
import { createGooglePhotos } from '../fake/google-photos-service'
import { ACCOUNTS, createGoogleService } from '../fake/google-service'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { folder, hub, until, webLocks } from '../library/helpers'
import { png } from '../media/bytes'
import { fakeMedia } from '../media/fake'
import { until as untilUploads } from '../transfer/helpers'

const NOON = Date.UTC(2025, 5, 2, 12)

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/** Tabs of one browser over one account, one fake Google Photos library and one journal. */
const browser = async ({ locks = true, channel = false, media = fakeMedia() } = {}) => {
  const server = createFakeServer()
  const google = createGoogleService()
  const photos = createGooglePhotos(google)
  const fake = createFakeFrames({ network: photos.handle, signedIn: () => fake.cookies('photos.google.com').SID !== undefined })
  const signIn = () => fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  await signIn()
  closers.push(() => fake.closeAll())
  const journal: JobStore = createMemoryJobStore()
  const open = new Set<string>()
  const marks = new Map<string, Seen>()
  const seen = (name: string) => marks.get(name) ?? marks.set(name, createSeen(false)).get(name)!
  const reads = { count: 0 }
  const shared = { locks: locks ? webLocks() : undefined, channel: channel ? hub() : undefined }

  const tab = async (tabId: string, account = 'alice') => {
    const device = createFakePlatform(server, { account })
    const platform: Platform = {
      ...device,
      frames: fake.frames,
      objects: {
        ...device.objects,
        get: (...args) => {
          reads.count++
          return device.objects.get(...args)
        },
      },
    }
    open.add(tabId)
    const app: App = createApp(platform, {
      now: server.time,
      origin: 'https://drive.example',
      tabId,
      ...shared,
      presence: { hold: () => {}, alive: async id => open.has(id) },
      jobs: () => journal,
      media,
      mount,
      seen,
      collectDelay: 1_000_000,
      save: async () => {},
    })
    const close = () => {
      open.delete(tabId)
      app.close()
    }
    closers.push(close)
    await expect.poll(() => app.state().session?.library.status()).toBe('ready')
    const session = app.state().session!
    return { app, device, session, close, signIn: () => session.googlePhotos()!.signIn() }
  }

  /** `count` photos in Google Photos, as the import page hands them over. */
  const picked = (count: number) => Array.from({ length: count }, (_, index) => {
    const bytes = png(40 + index, 30)
    const key = photos.add({ name: `${index}.png`, bytes, takenAt: NOON })
    return { origin: { source: 'google-photos' as const, key }, name: `${index}.png`, size: bytes.length, modifiedAt: NOON, path: ['Photos'] }
  })

  const downloads = () => photos.state.calls.filter(call => call === 'pLFTfd').length

  return { server, google, photos, fake, signIn, tab, picked, downloads, reads, journal }
}

type Tab = Awaited<ReturnType<Awaited<ReturnType<typeof browser>>['tab']>>

const phases = ({ session }: Tab) => session.uploads.view().jobs.map(job => job.phase)

const names = ({ session }: Tab) => [...session.library.view().nodes.values()].filter(isFile).map(node => node.name).sort()

test('an import is fetched from Google Photos through the session and lands in the library', async () => {
  const b = await browser()
  const tab = await b.tab('a')
  expect(await tab.signIn()).toBe('authed')
  await tab.session.uploads.add(b.picked(5), null)
  await expect.poll(() => phases(tab)).toEqual(Array(5).fill('done'))
  await until(tab.session.library, () => names(tab).length === 5)
  expect(names(tab)).toEqual(['0.png', '1.png', '2.png', '3.png', '4.png'])
})

test('signed out in the middle it waits, reads nothing back meanwhile, and goes on by itself after the sign-in', async () => {
  const b = await browser()
  const tab = await b.tab('a')
  expect(await tab.signIn()).toBe('authed')
  const { uploads } = tab.session
  const out = untilUploads(uploads, () => phases(tab).includes('done')).then(() => b.fake.frames.signOut(['google.com']))
  await uploads.add(b.picked(20), null)
  await out
  await expect.poll(() => uploads.view().pause).toBe('signed-out')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(new Set(phases(tab))).toEqual(new Set(['done', 'queued']))
  // What was saved so far has no picture yet, and would be downloaded again for one.
  expect(b.reads.count).toBe(0)

  await b.signIn()
  expect(await tab.signIn()).toBe('authed')
  await expect.poll(() => phases(tab), { timeout: 4_000 }).toEqual(Array(20).fill('done'))
  expect(uploads.view().pause).toBeNull()
})

// A tab knows of a photo only once the other one has saved it.
test('the same photos imported in two tabs at once are each downloaded and stored once', async () => {
  const b = await browser()
  const [first, second] = [await b.tab('a'), await b.tab('b')]
  expect([await first.signIn(), await second.signIn()]).toEqual(['authed', 'authed'])
  const picked = b.picked(8)
  await first.session.uploads.add(picked, null)
  await second.session.uploads.add(picked, null)
  await expect.poll(() => [...phases(first), ...phases(second)]).toEqual(Array(16).fill('done'))
  expect([names(await b.tab('c')).length, b.downloads()]).toEqual([8, 8])
})

test('what the first of two such tabs saves counts in the one that waits as well', async () => {
  const b = await browser({ channel: true })
  const [first, second] = [await b.tab('a'), await b.tab('b')]
  expect([await first.signIn(), await second.signIn()]).toEqual(['authed', 'authed'])
  const picked = b.picked(5)
  b.photos.state.stalled.add(picked[2]!.origin.key)
  await first.session.uploads.add(picked, null)
  await second.session.uploads.add(picked, null)
  await expect.poll(() => phases(second)).toEqual(['done', 'done', 'queued', 'done', 'done'])
  expect(phases(first)).toEqual(['done', 'done', 'uploading', 'done', 'done'])
})

test.for([['with Web Locks', true, ['done']], ['without them, where no tab can be told to be open', false, []]] as const)(
  'a sync takes over the import of a tab closed since: %s', async ([, locks, after]) => {
    const b = await browser({ locks })
    const first = await b.tab('a')
    const second = await b.tab('b')
    expect(await first.signIn()).toBe('authed')
    await b.fake.frames.signOut(['google.com'])
    await first.session.uploads.add(b.picked(1), null)
    await expect.poll(() => first.session.uploads.view().pause).toBe('signed-out')
    await second.app.sync()
    expect(phases(second)).toEqual([])

    first.close()
    await b.signIn()
    expect(await second.signIn()).toBe('authed')
    // It may only be reloading.
    await second.app.sync()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(phases(second)).toEqual([])
    await b.server.advance(30_000)
    await second.app.sync()
    await new Promise(resolve => setTimeout(resolve, 50))
    await expect.poll(() => phases(second)).toEqual(after)
  })

// Reading one back downloads the whole photo again.
test('a photo is read back for its picture only when the tab that had it closed before making one', async () => {
  const b = await browser()
  const first = await b.tab('a')
  expect(await first.signIn()).toBe('authed')
  const picked = b.picked(9)
  for (const { origin } of picked.slice(3)) b.photos.state.stalled.add(origin.key)
  await first.session.uploads.add(picked, null)
  await expect.poll(() => phases(first).filter(phase => phase === 'done').length).toBe(3)
  first.close()
  b.photos.state.stalled.clear()

  const again = await b.tab('a')
  await expect.poll(() => phases(again)).toEqual(Array(6).fill('done'))
  await again.session.uploads.add([{ file: new File([png(9, 9)], 'here.png', { type: 'image/png' }), path: [] }], null)
  await expect.poll(() => phases(again)).toEqual(Array(7).fill('done'))
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(b.reads.count).toBe(3)
})

test('photos that a tab saves for one that closed get their pictures while the rest is still on its way', async () => {
  const b = await browser()
  const [first, second] = [await b.tab('a'), await b.tab('b')]
  expect([await first.signIn(), await second.signIn()]).toEqual(['authed', 'authed'])
  const picked = b.picked(4)
  b.photos.state.stalled.add(picked[3]!.origin.key)
  await first.session.library.commit(folder('photos', 'Photos'))
  await second.app.sync()
  first.device.hold('files.write')
  await first.session.uploads.add(picked.slice(0, 3), null)
  await expect.poll(() => phases(first)).toEqual(Array(3).fill('stored'))
  await second.session.uploads.add(picked, null)
  first.close()
  await expect.poll(() => b.reads.count).toBe(3)
  expect(phases(second)).toContain('uploading')
})

test.for([['failed', 'failed'], ['waits for a sign-in', 'queued']] as const)(
  'one that was not saved yet when its tab closed gets its picture, though another import %s', async ([, other]) => {
    const b = await browser()
    const first = await b.tab('a')
    expect(await first.signIn()).toBe('authed')
    await first.session.library.commit(folder('photos', 'Photos'))
    const [photo, rest] = b.picked(2)
    const gone = { ...rest!, origin: { ...rest!.origin, key: 'gone' } }
    if (other === 'failed') {
      await first.session.uploads.add([gone], null)
      await expect.poll(() => phases(first)).toEqual(['failed'])
    } else {
      b.photos.state.stalled.add(rest!.origin.key)
      await first.session.uploads.add([rest!], null)
    }
    first.device.hold('files.write')
    await first.session.uploads.add([photo!], null)
    await expect.poll(() => phases(first)[1]).toBe('stored')
    first.close()
    if (other === 'queued') await b.fake.frames.signOut(['google.com'])

    const again = await b.tab('a')
    await expect.poll(() => phases(again)).toEqual([other, 'done'])
    await expect.poll(() => b.reads.count).toBe(1)
  })

const failingOnce = <A extends unknown[], R>(work: (...args: A) => Promise<R>) => {
  let failed = false
  return (...args: A): Promise<R> => {
    if (failed) return work(...args)
    failed = true
    return Promise.reject(new Error('The media worker stopped.'))
  }
}

// Its upload says Done, and a photo without a date is not even in Photos.
test.for([
  ['date', { describe: failingOnce(fakeMedia().describe) }],
  ['small picture', { thumb: failingOnce(fakeMedia().thumb) }],
] as const)('a photo is read back when its upload could not make its %s', async ([, failing]) => {
  const b = await browser({ media: fakeMedia(failing) })
  const tab = await b.tab('a')
  await tab.session.uploads.add([{ file: new File([png(9, 9)], 'here.png', { type: 'image/png' }), path: ['Photos'] }], null)
  await expect.poll(() => phases(tab)).toEqual(['done'])
  await expect.poll(() => [b.reads.count, timeline(tab.session.library.view()).length]).toEqual([1, 1])
})

// Every FKN app in a browser shares one Google sign-in, whoever of its people made it.
test('another Drive account in the same browser never sees the Google Photos of the one before, and signs in to its own', async () => {
  const b = await browser()
  b.picked(2)
  const listed = ({ session }: Tab) => session.googlePhotos()!.page(null).then(({ photos }) => photos.length, (error: { code: unknown }) => error.code)
  const alice = await b.tab('a')
  expect([await listed(alice), await alice.signIn(), await listed(alice)]).toEqual(['signed-out', 'authed', 2])
  alice.close()

  const bob = await b.tab('b', 'bob')
  expect(await listed(bob)).toBe('signed-out')
  // Google's window closes by itself, as Alice is still signed in there.
  expect([await bob.signIn(), await listed(bob), b.fake.cookies('photos.google.com').SID]).toEqual(['failed', 'signed-out', undefined])
  await b.signIn()
  expect([await bob.signIn(), await listed(bob)]).toEqual(['authed', 2])
  bob.close()
  expect(await listed(await b.tab('c'))).toBe('signed-out')
})

test('with Google Drive as the default storage one sign-in brings both back, and the import can finish', async () => {
  const b = await browser()
  const tab = await b.tab('a')
  const { storage, uploads } = tab.session
  const box = await storage.add({ kind: 'site', name: 'Box', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false })
  expect([await storage.signIn(box), await tab.signIn()]).toEqual(['authed', 'authed'])
  await storage.setPrimary(box)
  const out = untilUploads(uploads, () => phases(tab).includes('done')).then(() => b.fake.frames.signOut(['google.com']))
  await uploads.add(b.picked(20), null)
  await out
  await expect.poll(() => uploads.view().pause !== null && !phases(tab).includes('uploading')).toBe(true)
  await expect(tab.session.backends().get(box)!.put(new Blob(['a']))).rejects.toMatchObject({ code: 'denied' })
  expect(await storage.status(box)).toBe('signed-out')

  await b.signIn()
  expect(await tab.signIn()).toBe('authed')
  uploads.retryAll()
  await expect.poll(() => phases(tab), { timeout: 4_000 }).toEqual(Array(20).fill('done'))
  expect(await storage.status(box)).toBe('ready')
})

test('a default storage that waits for a sign-in stops the downloads, and they go on by themselves once it is there', async () => {
  const b = await browser()
  const tab = await b.tab('a')
  const { storage, uploads } = tab.session
  const box = await storage.add({ kind: 'site', name: 'Box', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false })
  expect([await storage.signIn(box), await tab.signIn()]).toEqual(['authed', 'authed'])
  await storage.setPrimary(box)
  await b.fake.frames.signOut(['google.com'])
  await expect(tab.session.backends().get(box)!.put(new Blob(['a']))).rejects.toMatchObject({ code: 'denied' })

  await uploads.add(b.picked(5), null)
  await expect.poll(() => uploads.view().pause).toBe('storage')
  expect(uploads.view().jobs.map(job => [job.phase, job.attempts])).toEqual(Array(5).fill(['queued', 0]))

  await b.signIn()
  expect(await storage.signIn(box)).toBe('authed')
  await expect.poll(() => phases(tab), { timeout: 4_000 }).toEqual(Array(5).fill('done'))
})
