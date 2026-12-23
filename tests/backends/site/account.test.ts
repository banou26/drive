// FKN's jar holds one sign-in per service, shared by every storage, the Google Photos import and other FKN apps, so the
// account in it can become another one than a storage was set up with. That storage must then read signed out before
// anything of the other account is listed, read, written or removed, and signing in again must let the person choose. The
// account itself is never kept, and the person's own browser session is never signed out.
import type { SiteProvider } from '../../../src/backends/site/agent'
import type { SiteSessionOptions } from '../../../src/backends/site/session'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { GOOGLE_DRIVE } from '../../../src/backends/site/google'
import { GOOGLE_PHOTOS } from '../../../src/backends/site/google-photos'
import { ONEDRIVE } from '../../../src/backends/site/onedrive'
import { createSeen, createSiteSession } from '../../../src/backends/site/session'
import { createSiteStore } from '../../../src/backends/site/store'
import { readAll } from '../../../src/crypto/bytes'
import { createFakeFrames } from '../../fake/frames'
import { createGooglePhotos } from '../../fake/google-photos-service'
import { ACCOUNTS, createGoogleService } from '../../fake/google-service'
import { createMemoryService, SERVICE_ORIGIN } from '../../fake/memory-service'
import { CID, createOnedriveService, LOGIN_LIVE, ONEDRIVE_ORIGIN, tokenKey } from '../../fake/onedrive-service'
import { googleRig } from './google-rig'
import { MEMORY_PROVIDER } from './memory-provider'
import { onedriveRig } from './onedrive-rig'
import { manualTimers, mount, settle, until } from './rig'

const PING = 2_000
const DENIED = { code: 'denied' }

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const storage = (id: string) => ({ jar: 'persistent' as const, folder: 'FKN Drive', id })

/** The lines of a fake's log that ask for anything but who is signed in. */
const files = (log: string[]) => log.filter(line => /files|items|root|download/.test(line))

/** A Google Drive or OneDrive rig, and how to make its next sign-in another account's. */
const RIGS = {
  'Google Drive': async (options: { signedIn?: boolean, session?: Partial<SiteSessionOptions> }) => {
    const rig = await googleRig(options)
    return { ...rig, state: rig.google.state, account: 'perm-0123', provider: GOOGLE_DRIVE }
  },
  OneDrive: async (options: { signedIn?: boolean, session?: Partial<SiteSessionOptions> }) => {
    const rig = await onedriveRig(options)
    return { ...rig, state: rig.onedrive.state, account: 'od-drive-0123', provider: ONEDRIVE }
  },
}

describe.for(Object.entries(RIGS))('%s', ([, rigOf]) => {
  test('what a device keeps is a hash of the storage and the account, that names neither', async () => {
    const marks = new Set<string | null>()
    for (const id of ['storage-1', 'storage-2']) {
      const seen = createSeen(false)
      const rig = await rigOf({ session: { seen, config: storage(id) } })
      expect([seen.get(), rig.session.seen()]).toEqual([null, false])
      expect(await rig.session.signIn()).toBe('authed')
      expect(rig.session.seen()).toBe(true)
      expect(seen.get()).toMatch(/^[\w-]{43}$/)
      marks.add(seen.get())
    }
    expect(marks.size).toBe(2)
  })

  test('another account reads signed out, with nothing asked but who it is', async () => {
    const seen = createSeen(false)
    const first = await rigOf({ session: { seen, config: storage('s') } })
    await first.session.signIn()
    const mark = seen.get()

    const rig = await rigOf({ signedIn: false, session: { seen, config: storage('s') } })
    rig.state.account = 'somebody-else'
    await rig.signIn()
    expect(rig.session.status()).toBe('unknown')
    rig.state.log = []
    await expect(rig.store.list('')).rejects.toMatchObject(DENIED)
    expect(rig.state.log.length).toBeGreaterThan(0)
    expect(files(rig.state.log)).toEqual([])
    expect([rig.session.status(), rig.session.seen(), rig.fake.open()]).toEqual(['signed-out', true, 0])

    rig.state.log = []
    await expect(rig.store.put('a.txt', new Blob(['a']))).rejects.toMatchObject(DENIED)
    await expect(rig.store.size('a.txt')).rejects.toMatchObject(DENIED)
    await expect(rig.store.remove('a.txt')).rejects.toMatchObject(DENIED)
    await expect(readAll(rig.store.read('a.txt', 0, 1))).rejects.toMatchObject(DENIED)
    expect([rig.state.log, seen.get()]).toEqual([[], mark])
  })

  test('what a device kept before the account was takes the first account, and holds to it from then on', async () => {
    const seen = createSeen(true)
    const rig = await rigOf({ session: { seen, config: storage('s') } })
    await rig.store.put('a.txt', new Blob(['a']))
    expect(seen.get()).toMatch(/^[\w-]{43}$/)
    rig.state.account = 'somebody-else'
    await rig.signIn()
    await expect(rig.open({ seen, config: storage('s') }).store.size('a.txt')).rejects.toMatchObject(DENIED)
  })

  test('a sign-in that meets another account signs the jar out and fails, so the next one can be to the right account', async () => {
    const seen = createSeen(false)
    const rig = await rigOf({ session: { seen, config: storage('s') } })
    await rig.session.signIn()
    rig.state.account = 'somebody-else'
    await rig.signIn()
    const { session, store } = rig.open({ seen, config: storage('s') })
    expect(await session.signIn()).toBe('failed')
    expect([session.status(), rig.fake.counts.signOuts]).toEqual(['signed-out', [rig.provider.domains]])
    for (const host of rig.provider.domains) expect(rig.fake.cookies(host), host).toEqual({})

    rig.state.account = rig.account
    await rig.signIn()
    expect(await session.signIn()).toBe('authed')
    await store.put('a.txt', new Blob(['mine']))
    expect([await store.size('a.txt'), rig.fake.counts.signOuts.length]).toEqual([4, 1])
    session.close()
  })

  test('a storage that took the wrong account refuses the right one until it is signed out itself, and then holds to that', async () => {
    const rig = await rigOf({ signedIn: false, session: { seen: createSeen(false), config: storage('s') } })
    const signInTo = async (account: string) => {
      rig.state.account = account
      await rig.signIn()
      return rig.session.signIn()
    }
    expect([await signInTo('somebody-else'), await signInTo(rig.account)]).toEqual(['authed', 'failed'])
    await rig.session.signOut()
    expect([await signInTo(rig.account), await signInTo('somebody-else'), await signInTo(rig.account)]).toEqual(['authed', 'failed', 'authed'])
  })

  test('a page already open goes on when another tab signs the same account in again, and stops for another account', async () => {
    const rig = await rigOf({})
    await rig.store.put('a.txt', new Blob(['a']))
    await rig.signIn()
    expect([await rig.store.size('a.txt'), rig.fake.counts.attaches]).toEqual([1, 1])

    rig.state.account = 'somebody-else'
    await rig.signIn()
    rig.state.log = []
    await expect(rig.store.put('dir/b.txt', new Blob(['b']))).rejects.toMatchObject(DENIED)
    expect([files(rig.state.log), rig.session.status(), rig.fake.counts.attaches]).toEqual([[], 'signed-out', 1])
  })

  test('nor does it go on for another account when its document is replaced', async () => {
    const rig = await rigOf({})
    await rig.store.put('a.txt', new Blob(['a']))
    rig.state.account = 'somebody-else'
    await rig.signIn()
    rig.fake.navigate()
    rig.state.log = []
    const { error } = await settle(rig.store.size('a.txt'), rig.timers, PING)
    expect(error).toMatchObject(DENIED)
    expect(files(rig.state.log)).toEqual([])
  })
})

test('a Google Drive that does not say whose it is works as ever and leaves what the device keeps as it was', async () => {
  for (const kept of ['1', 'the hash of an account']) {
    const seen = createSeen(true)
    seen.set(kept)
    const rig = await googleRig({ signedIn: false, session: { seen } })
    rig.google.state.account = ''
    await rig.signIn()
    await rig.store.put('a.txt', new Blob(['a']))
    expect([await rig.store.size('a.txt'), seen.get(), rig.session.status()]).toEqual([1, kept, 'ready'])
  }
})

// Files are asked for with a token OneDrive's own app keeps per person beside the cookies, and signing the jar out leaves it.
test.for([
  ['alone there, as this one\'s has not come yet', false],
  ['beside this one\'s, expiring later, and refused with a page', true],
] as const)('a token of another OneDrive account goes with no request for a file: %s', async ([, both]) => {
  const rig = await onedriveRig({ signedIn: false })
  rig.onedrive.state.account = 'somebody-else'
  await rig.signIn()
  await rig.fake.frames.signOut(ONEDRIVE.domains)
  const storage = rig.fake.storage(ONEDRIVE_ORIGIN)
  const theirs = JSON.parse(storage.get(tokenKey('somebody-else')) ?? '') as { value: string, expiration: number }
  storage.set(tokenKey('somebody-else'), JSON.stringify({ ...theirs, expiration: theirs.expiration + 60_000 }))
  rig.onedrive.state.account = 'od-drive-0123'
  if (both) await rig.signIn()
  else await rig.fake.visit(`${LOGIN_LIVE}/signin`, { method: 'POST' })

  const theirRequests: string[] = []
  rig.onedrive.state.log = []
  rig.onedrive.state.after = (request, response) => {
    if (request.headers.authorization !== `Bearer ${theirs.value}`) return
    theirRequests.push(`${request.method} ${new URL(request.url).pathname}`)
    if (both) Object.assign(response, { status: 403, body: '<!doctype html><title>Access denied</title>' })
  }
  await rig.store.put('a.txt', new Blob(['a']))
  expect(await rig.store.size('a.txt')).toBe(1)
  expect(theirRequests).toEqual([`GET /personal/${CID}/_api/v2.0/drive`])
  // Asked once, and never again of the token that took its place.
  expect(rig.onedrive.state.log.filter(line => line.endsWith(`/personal/${CID}/_api/v2.0/drive`))).toHaveLength(1)
})

/** The memory service, whose account a test names and may hold back, and sessions over it. */
const memoryRig = () => {
  const who = { name: 'me', asked: 0, told: Promise.resolve() }
  const service = createMemoryService()
  const fake = createFakeFrames({
    origin: SERVICE_ORIGIN,
    fetch: async (request, jar) => {
      if (new URL(request.url).pathname !== '/api/me') return service.fetch(request, jar)
      who.asked++
      await who.told
      return Response.json({ name: who.name })
    },
  })
  const open = (options: Pick<SiteSessionOptions, 'config' | 'seen'> & Partial<SiteSessionOptions>) => {
    const session = createSiteSession({ frames: fake.frames, mount, provider: MEMORY_PROVIDER, schedule: manualTimers().schedule, ...options })
    closers.push(session.close)
    return session
  }
  closers.push(fake.closeAll)
  return { who, service, fake, open }
}

test('on the browser\'s own session another account fails the sign-in too, and nothing is ever signed out', async () => {
  const { who, service, fake, open } = memoryRig()
  const kept = { config: { ...storage('s'), jar: 'native' as const }, seen: createSeen(false) }
  await open(kept).signIn()
  who.name = 'you'
  const session = open(kept)
  await expect(createSiteStore(session).put('a.txt', new Blob(['a']))).rejects.toMatchObject(DENIED)
  expect(await session.signIn()).toBe('failed')
  await expect(session.signOut()).rejects.toMatchObject({ code: 'unavailable' })
  expect([fake.counts.signOuts, service.files(), session.status()]).toEqual([[], [], 'signed-out'])
  who.name = 'me'
  expect(await session.signIn()).toBe('authed')
})

test('a window closed over another account fails and signs the jar out, and so does one whose jar then refuses', async () => {
  const { who, fake, open } = memoryRig()
  const kept = { config: storage('s'), seen: createSeen(false) }
  await open(kept).signIn()
  who.name = 'you'
  const session = open(kept)
  fake.nextSignIn('closed')
  expect(await session.signIn()).toBe('failed')
  expect(fake.counts.signOuts).toHaveLength(1)
  fake.signIn()
  fake.frames.signOut = () => Promise.reject(new Error('The jar did not take it.'))
  expect(await session.signIn()).toBe('failed')
})

test('a page still being opened when the jar is signed out never reads as signed in', async () => {
  const { who, fake, open } = memoryRig()
  const seen = createSeen(true)
  const session = open({ config: storage('s'), seen })
  let tell = () => {}
  who.told = new Promise(resolve => {
    tell = resolve
  })
  const opening = session.call('size', ['a.txt']).then(() => null, (error: unknown) => error)
  expect(await until(() => who.asked === 1)).toBe(true)
  await session.signOut()
  tell()
  expect(await opening).toMatchObject({ code: 'unavailable' })
  expect([session.status(), seen.get(), fake.open()]).toEqual(['signed-out', null, 0])
})

test('a sign-out of FKN\'s jar reaches no session on the browser\'s own, and none that was closed', async () => {
  const { open } = memoryRig()
  const on = (jar: 'persistent' | 'native') => open({ config: { ...storage('s'), jar }, seen: createSeen(true) })
  const [left, closed, own] = [on('persistent'), on('persistent'), on('native')]
  for (const session of [left, closed, own]) await session.call('size', ['a.txt'])
  closed.close()
  await left.signOut()
  expect([left, closed, own].map(session => session.status())).toEqual(['signed-out', 'ready', 'ready'])
})

test('a sign-out ends every session of that service on the jar at once, and no other service\'s', async () => {
  const google = createGoogleService()
  const photos = createGooglePhotos(google)
  const onedrive = createOnedriveService()
  const fake = createFakeFrames({ network: request => (new URL(request.url).host.endsWith('live.com') ? onedrive.handle(request) : photos.handle(request)) })
  closers.push(fake.closeAll)
  await fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  await fake.visit(`${LOGIN_LIVE}/signin`, { method: 'POST' })
  await fake.visit(`${ONEDRIVE_ORIGIN}/`)
  const open = (provider: SiteProvider) => {
    const seen = createSeen(true)
    const session = createSiteSession({ frames: fake.frames, mount, provider, config: { jar: 'persistent', folder: '' }, seen, schedule: manualTimers().schedule })
    closers.push(session.close)
    return { session, seen }
  }
  const [drive, library, box] = [open(GOOGLE_DRIVE), open(GOOGLE_PHOTOS), open(ONEDRIVE)]
  for (const { session } of [drive, box]) await session.call('size', ['a.txt'])
  await library.session.call('timeline', [null])
  const told: string[] = []
  drive.session.subscribe(() => told.push(drive.session.status()))

  await library.session.signOut()
  expect([drive, library, box].map(({ session }) => session.status())).toEqual(['signed-out', 'signed-out', 'ready'])
  expect([told, fake.origins()]).toEqual([['signed-out'], [ONEDRIVE_ORIGIN]])
  // The storage still holds to its account; the library may be anyone's next.
  expect([drive.seen.get(), library.seen.get()]).toEqual([expect.stringMatching(/^[\w-]{43}$/), null])
})

test('a sign-in brings back the other sessions of that service that were signed in before, each still for its own account', async () => {
  const google = createGoogleService()
  const photos = createGooglePhotos(google)
  const fake = createFakeFrames({ network: photos.handle, signedIn: () => fake.cookies('photos.google.com').SID !== undefined })
  closers.push(fake.closeAll)
  const signIn = () => fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  const open = (provider: SiteProvider, before: boolean) => {
    const session = createSiteSession({ frames: fake.frames, mount, provider, config: { jar: 'persistent', folder: '' }, seen: createSeen(before), schedule: manualTimers().schedule })
    closers.push(session.close)
    return session
  }
  const [drive, library, fresh] = [open(GOOGLE_DRIVE, true), open(GOOGLE_PHOTOS, true), open(GOOGLE_DRIVE, false)]
  const ask = { drive: () => drive.call('size', ['a.txt']), library: () => library.call('timeline', [null]) }
  const statuses = () => [drive, library, fresh].map(session => session.status())
  const end = async () => {
    await fake.frames.signOut(GOOGLE_DRIVE.domains)
    for (const call of [ask.drive, ask.library]) await expect(call()).rejects.toBeDefined()
    expect(statuses()).toEqual(['signed-out', 'signed-out', 'signed-out'])
  }
  await signIn()
  await ask.drive()
  await ask.library()

  await end()
  await signIn()
  expect(await library.signIn()).toBe('authed')
  expect(statuses()).toEqual(['unknown', 'ready', 'signed-out'])
  expect(await ask.drive()).toBeNull()
  expect(statuses()).toEqual(['ready', 'ready', 'signed-out'])

  await end()
  google.state.account = 'somebody-else'
  await signIn()
  expect(await library.signIn()).toBe('authed')
  await expect(ask.drive()).rejects.toMatchObject({ code: 'signed-out' })
  expect(statuses()).toEqual(['signed-out', 'ready', 'signed-out'])
})
