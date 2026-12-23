// A site session holds a page of another service on this tab. It must not keep that page while nothing needs it, must
// never drop it under a running transfer, and once the person is signed out there it must stop touching the service at
// all, so transfers wait for a sign-in instead of failing their way through every file.
import type { SignInOutcome } from '../../../src/platform/port'

import { describe, expect, test } from 'vite-plus/test'

import { createSeen } from '../../../src/backends/site/session'
import { readAll } from '../../../src/crypto/bytes'
import { platformError } from '../../../src/platform/port'
import { patterned } from '../../pattern'
import { settle, siteRig, until } from './rig'

const MIB = 1_048_576
const IDLE = 5 * 60_000
const DEADLINE = 60_000

/** Holds every PUT of a chunk until `release` is called. */
const holdWrites = (rig: ReturnType<typeof siteRig>) => {
  let release = () => {}
  const held = new Promise<void>(resolve => {
    release = resolve
  })
  let reached = false
  rig.service.state.onWrite = async () => {
    reached = true
    await held
  }
  return { release, reached: () => reached }
}

describe('attaching', () => {
  test('nothing is attached before the first use, which attaches once and asks the service who is signed in', async () => {
    const rig = siteRig()
    expect(rig.fake.counts.attaches).toBe(0)
    expect(rig.session.status()).toBe('unknown')
    await rig.store.put('a.txt', new Blob(['a']))
    expect(await rig.store.size('a.txt')).toBe(1)
    expect([rig.fake.counts.attaches, rig.session.status()]).toEqual([1, 'ready'])
  })

  test('on the browser\'s own session a page whose origin is opaque (sandboxed) is signed out at once, and nothing is installed', async () => {
    const rig = siteRig({ session: { config: { jar: 'native', folder: 'Drive' } } })
    rig.fake.sandbox()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect([rig.session.status(), rig.fake.counts.evaluates, rig.fake.open()]).toEqual(['signed-out', 1, 0])
  })

  test('on the browser\'s own session the service\'s page on its origin is used', async () => {
    const rig = siteRig({ session: { config: { jar: 'native', folder: 'Drive' } } })
    await rig.store.put('a.txt', new Blob(['a']))
    expect([await rig.store.size('a.txt'), rig.session.status()]).toEqual([1, 'ready'])
  })

  test('a declined permission rejects denied and attaches nothing further', async () => {
    const rig = siteRig()
    rig.fake.decline()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect([rig.fake.open(), rig.fake.counts.evaluates, rig.session.status()]).toEqual([0, 0, 'signed-out'])
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    await expect(readAll(rig.store.read('a.txt', 0, 1))).rejects.toMatchObject({ code: 'denied' })
    expect([rig.fake.counts.attaches, rig.fake.counts.evaluates]).toEqual([1, 0])
  })
})

test('a page that cannot be attached is busy, as it says nothing of a file, and unavailable to a storage; any other refusal stays as it was', async () => {
  const rig = siteRig()
  for (const [code, answered, stored] of [['unavailable', 'busy', 'unavailable'], ['denied', 'denied', 'denied']] as const) {
    rig.fake.frames.attach = () => Promise.reject(platformError(code, 'The frame did not come.'))
    await expect(rig.session.call('size', ['a.txt'])).rejects.toMatchObject({ code: answered, message: 'The frame did not come.' })
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: stored, message: 'The frame did not come.' })
  }
  expect(rig.session.status()).toBe('unknown')
})

describe('the idle timer', () => {
  test('closes the page after 5 minutes without work, and the next use attaches again', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    rig.timers.fire(IDLE - 1)
    expect(rig.fake.open()).toBe(1)
    rig.timers.fire(IDLE)
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
    expect(await rig.store.size('a.txt')).toBe(1)
    expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([2, 1])
  })

  test('never closes the page while an operation runs, and starts over once it ends', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    const hold = holdWrites(rig)
    const writing = rig.store.put('b.bin', new Blob([patterned(MIB)]))
    expect(await until(hold.reached)).toBe(true)
    rig.timers.fire(IDLE)
    await until(() => rig.fake.open() === 0, 20)
    expect(rig.fake.open()).toBe(1)
    hold.release()
    await writing
    expect(rig.timers.live().map(timer => timer.ms)).toEqual([IDLE])
    expect(rig.service.files()).toEqual(['Drive/a.txt', 'Drive/b.bin'])
  })

  test('a read holds the page until it ends', async () => {
    const rig = siteRig()
    await rig.store.put('c.bin', new Blob([patterned(3 * MIB)]))
    const reader = rig.store.read('c.bin', 0, 3 * MIB).getReader()
    await reader.read()
    expect(rig.timers.live().filter(timer => timer.ms === IDLE)).toEqual([])
    await reader.cancel()
    expect(rig.timers.live().map(timer => timer.ms)).toEqual([IDLE])
  })
})

test('a closed session attaches nothing again: not for a call, a read begun just before, or a sign-in window that ends after', async () => {
  const rig = siteRig()
  await rig.store.put('a.txt', new Blob(['a']))
  const reading = readAll(rig.session.read('a.txt', 0, 1))
  const signing = rig.session.signIn()
  rig.session.close()
  await expect(reading).rejects.toMatchObject({ code: 'unavailable' })
  expect(await signing).toBe('failed')
  await expect(rig.session.call('size', ['a.txt'])).rejects.toMatchObject({ code: 'unavailable' })
  expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([1, 0])
})

describe('signing out', () => {
  test('in the middle of an upload it rejects denied, leaves no file, and later calls touch nothing until a sign-in', async () => {
    const rig = siteRig()
    await rig.store.put('first.txt', new Blob(['first']))
    rig.service.state.onWrite = count => {
      if (count === 2) rig.fake.signOut()
    }
    await expect(rig.store.put('big.bin', new Blob([patterned(20 * MIB)]))).rejects.toMatchObject({ code: 'denied' })
    expect(rig.service.files()).toEqual(['Drive/first.txt'])
    expect(rig.session.status()).toBe('signed-out')

    const before = [rig.fake.counts.evaluates, rig.service.state.fetches]
    await expect(rig.store.size('first.txt')).rejects.toMatchObject({ code: 'denied' })
    await expect(rig.store.put('later.txt', new Blob(['later']))).rejects.toMatchObject({ code: 'denied' })
    await expect(readAll(rig.store.read('first.txt', 0, 5))).rejects.toMatchObject({ code: 'denied' })
    await expect(rig.store.list('')).rejects.toMatchObject({ code: 'denied' })
    expect([rig.fake.counts.evaluates, rig.service.state.fetches]).toEqual(before)

    let changes = 0
    rig.session.subscribe(() => { changes++ })
    const signing = rig.session.signIn()
    expect(rig.fake.counts.windows).toBe(1)
    rig.fake.signIn()
    expect(await signing).toBe('authed')
    expect(rig.session.status()).toBe('ready')
    expect(changes).toBe(1)
    await rig.store.put('later.txt', new Blob(['later']))
    expect(new TextDecoder().decode(await readAll(rig.store.read('later.txt', 0, 5)))).toBe('later')
  })

  test('a sign-in window closed while still signed out leaves the session signed out', async () => {
    const rig = siteRig()
    rig.fake.signOut()
    await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
    expect(rig.session.status()).toBe('signed-out')
    const signing = rig.session.signIn()
    expect(rig.fake.counts.windows).toBe(1)
    rig.fake.closeWindows()
    expect(await signing).toBe('closed')
    expect(rig.session.status()).toBe('signed-out')
  })
})

test('a sign-in whose check fails for another reason than being signed out stays signed out all along', async () => {
  const frames = {
    extension: () => false,
    warm: () => {},
    attach: () => Promise.reject(new Error('The network is down.')),
    signIn: () => Promise.resolve<SignInOutcome>('authed'),
    signOut: () => Promise.resolve(),
  }
  const rig = siteRig({ session: { seen: createSeen(false), frames } })
  const states: string[] = []
  rig.session.subscribe(() => states.push(rig.session.status()))
  expect(await rig.session.signIn()).toBe('failed')
  expect([rig.session.status(), states]).toEqual(['signed-out', []])
  await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'denied' })
})

describe('a lost attachment', () => {
  test('one that died silently rejects unavailable after the deadline, and the next use attaches a fresh page', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    rig.fake.die()
    const { error } = await settle(rig.store.size('a.txt'), rig.timers, DEADLINE, 1)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([1, 0])
    expect(await rig.store.size('a.txt')).toBe(1)
    expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([2, 1])
  })

  test('one FKN ended by replacing its own frame is closed at once, and the next use attaches a fresh page with no deadline', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    rig.fake.replace()
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
    expect(await rig.store.size('a.txt')).toBe(1)
    expect([rig.fake.counts.attaches, rig.fake.open(), rig.timers.live().map(timer => timer.ms)]).toEqual([2, 1, [IDLE]])
  })

  test('a read still on the ended page fails without dropping the fresh page attached since', async () => {
    const rig = siteRig()
    await rig.store.put('c.bin', new Blob([patterned(8 * MIB)]))
    const reader = rig.store.read('c.bin', 0, 8 * MIB).getReader()
    await reader.read()
    rig.fake.replace()
    expect(await rig.store.size('c.bin')).toBe(8 * MIB)
    await expect((async () => {
      for (;;) if ((await reader.read()).done) return
    })()).rejects.toMatchObject({ code: 'unavailable' })
    expect(await rig.store.size('c.bin')).toBe(8 * MIB)
    expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([2, 1])
  })

  test('an attach that fails on the ended page leaves the fresh page held, so the idle timer still closes it', async () => {
    const rig = siteRig()
    rig.service.state.stall = request => new URL(request.url).pathname === '/api/me'
    const first = rig.store.size('a.txt')
    expect(await until(() => rig.service.state.stalled === 1)).toBe(true)
    rig.fake.replace()
    rig.service.state.stall = null
    await rig.store.put('a.txt', new Blob(['a']))
    expect((await settle(first, rig.timers, DEADLINE)).error).toMatchObject({ code: 'unavailable' })
    expect(await rig.store.size('a.txt')).toBe(1)
    expect([rig.fake.counts.attaches, rig.fake.open()]).toEqual([2, 1])
    rig.timers.fire(IDLE)
    expect(await until(() => rig.fake.open() === 0)).toBe(true)
  })

  test('a service that never answers rejects unavailable after two deadlines, and the page is attached again after', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    rig.service.state.stall = request => new URL(request.url).pathname === '/api/children'
    const { error } = await settle(rig.store.size('a.txt'), rig.timers, DEADLINE)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect([rig.service.state.stalled, rig.fake.open()]).toEqual([2, 0])
    rig.service.state.stall = null
    expect(await rig.store.size('a.txt')).toBe(1)
    expect(rig.fake.counts.attaches).toBe(2)
  })
})

test('an iframe element answered twice by mount is refused on the second attach', async () => {
  const iframe = { remove: () => {} } as HTMLIFrameElement
  const rig = siteRig({ session: { mount: () => iframe } })
  await rig.store.put('a.txt', new Blob(['a']))
  rig.timers.fire(IDLE)
  expect(await until(() => rig.fake.open() === 0)).toBe(true)
  await expect(rig.store.size('a.txt')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('already attached') })
  expect(rig.fake.counts.attaches).toBe(1)
})

describe('signing in', () => {
  test('the platform is asked in the caller\'s turn, before anything is awaited, with the provider\'s sign-in', () => {
    const rig = siteRig()
    void rig.session.signIn()
    expect(rig.fake.counts.signIns).toEqual([{ id: 'memory', url: 'https://files.example.test/sign-in', domains: ['files.example.test'], jar: 'persistent', signedIn: '#account', reason: 'Keep your Drive files in your Memory Files storage' }])
    rig.fake.closeWindows()
  })

  test.for(['blocked', 'unsupported', 'not-ready', 'failed'] as const)('%s is answered as it is: nothing attached or dropped, nothing asked, the status unmoved', async outcome => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    const before = [rig.fake.counts.attaches, rig.fake.counts.allows, rig.fake.counts.evaluates, rig.fake.open()]
    rig.fake.nextSignIn(outcome)
    expect(await rig.session.signIn()).toBe(outcome)
    expect([rig.fake.counts.attaches, rig.fake.counts.allows, rig.fake.counts.evaluates, rig.fake.open()]).toEqual(before)
    expect([rig.fake.counts.windows, rig.session.status()]).toEqual([0, 'ready'])

    const fresh = siteRig({ session: { seen: createSeen(false) } })
    fresh.fake.nextSignIn(outcome)
    expect(await fresh.session.signIn()).toBe(outcome)
    expect([fresh.fake.counts.attaches, fresh.fake.counts.allows, fresh.session.status()]).toEqual([0, 0, 'signed-out'])
  })

  test('a window closed after the person signed in there ends authed, through the probe', async () => {
    const rig = siteRig({ session: { seen: createSeen(false) } })
    rig.fake.nextSignIn('closed')
    expect(await rig.session.signIn()).toBe('authed')
    expect([rig.session.status(), rig.fake.counts.attaches, rig.fake.counts.allows]).toEqual(['ready', 1, 1])
  })

  test('a window closed while still signed out ends closed, and the status stays signed out', async () => {
    const rig = siteRig({ session: { seen: createSeen(false) } })
    rig.fake.signOut()
    rig.fake.nextSignIn('closed')
    expect(await rig.session.signIn()).toBe('closed')
    expect(rig.session.status()).toBe('signed-out')
  })

  test('authed with a probe that fails ends failed, and the status stays as it was', async () => {
    const rig = siteRig({ session: { seen: createSeen(false) } })
    rig.fake.decline()
    expect(await rig.session.signIn()).toBe('failed')
    expect(rig.session.status()).toBe('signed-out')
  })

  test('authed drops the page it held and attaches a fresh one for the probe', async () => {
    const rig = siteRig()
    await rig.store.put('a.txt', new Blob(['a']))
    expect(await rig.session.signIn()).toBe('authed')
    expect(await until(() => rig.fake.open() === 1)).toBe(true)
    expect(rig.fake.counts.attaches).toBe(2)
  })
})
