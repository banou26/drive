// Another app reaches the person's Drive only through these calls. What it is told and what it may do rests on the person's
// yes as it is stored now, and each thing in the way has a word of its own that the app turns into a line for the person.
import type { Access, FileToSave } from '../../src/package/contract'
import type { Platform } from '../../src/platform/port'
import type { FakeDevice } from '../fake/platform'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createApps } from '../../src/app/apps'
import { followAccount } from '../../src/app/follow'
import { createFknBackend, roomIn } from '../../src/backends/fkn'
import { APPS } from '../../src/domain/apps'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createLibrary } from '../../src/library/library'
import { askerOf, filesFor } from '../../src/package/files'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'

const RIPPLE = { id: 'app1', name: 'Ripple' }

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.useRealTimers()
})

const world = () => {
  const server = createFakeServer({ now: () => 1_700_000_000_000 })
  const tab = (options: {
    account?: string | null
    locked?: boolean
    files?: Partial<Platform['files']>
    /** What FKN does otherwise with the account. */
    signIn?: (device: FakeDevice) => Partial<Platform['account']>
  } = {}) => {
    const { account = 'alice', locked, files, signIn } = options
    const device = createFakePlatform(server, { account, locked })
    const platform = { ...device, files: { ...device.files, ...files }, account: { ...device.account, ...signIn?.(device) } }
    const app = followAccount(platform, who => {
      const library = createLibrary({ files: platform.files, now: server.time, flushDelay: 0 })
      return { account: who, library, fkn: createFknBackend(platform.objects), room: async () => roomIn(await platform.files.quota()), close: library.close }
    })
    closers.push(app.close)
    const question = vi.fn(async () => true)
    const sleep = vi.fn(() => server.setHourlyCreates(1_000))
    return { device, app, question, sleep, drive: filesFor(app, RIPPLE, { question, now: server.time, sleep }) }
  }
  return { server, tab }
}

const stateOf = async (answer: Promise<Access>) => (await answer).state

const allowed = async () => {
  const w = world()
  const tab = w.tab()
  expect(await stateOf(tab.drive.ask())).toBe('allowed')
  return { ...w, ...tab, library: tab.app.state().session!.library }
}

const file = (path: string, text = 'one', fields: Partial<FileToSave> = {}): FileToSave => {
  const bytes = new TextEncoder().encode(text)
  return { path, size: bytes.byteLength, modifiedAt: 5, read: async (start, end) => bytes.slice(start, end), ...fields }
}

const idOf = (result: { id: string } | { refused: string }) => ('id' in result ? result.id : result.refused)

describe('who is asking', () => {
  const [id, name] = [...APPS][0]!
  const proved = { brokered: true, package: `fkn:app:${id}` }

  test('is an app Drive knows, proved by FKN\'s broker', () => {
    expect(askerOf(proved)).toEqual({ id, name })
    expect(name).toBe('Ripple')
  })

  test.for([
    ['an app nobody proved', { brokered: true, package: null }],
    ['one that only says so itself', { ...proved, brokered: false }],
    ['another app', { brokered: true, package: 'fkn:app:1ify3klog2ns2qp2vk2xmxep3rjsimrwyxrrq33qxzamx4ctxlxja' }],
    ['another kind of address', { brokered: true, package: `npm:${id}` }],
  ] as const)('is nobody for %s', ([, info]) => {
    expect(askerOf(info)).toBe(null)
  })
})

describe('the question', () => {
  test('is asked once, and the yes holds on every device of the account', async () => {
    const { tab } = world()
    const { drive, question } = tab()
    expect(await drive.access()).toEqual({ state: 'ask' })
    expect(await stateOf(drive.ask())).toBe('allowed')
    expect(question.mock.calls).toEqual([['Ripple']])
    expect(await stateOf(drive.ask())).toBe('allowed')
    expect(question).toHaveBeenCalledTimes(1)
    expect(await stateOf(tab().drive.access())).toBe('allowed')
    expect(await stateOf(tab({ account: 'bob' }).drive.access())).toBe('ask')
  })

  test('comes with the room that is left, but for what Drive needs to record deletions', async () => {
    const { server, tab } = world()
    await server.setQuotaLimit(10 * 1_048_576)
    const { drive } = tab()
    const { room } = await drive.ask()
    expect(room).toBeGreaterThan(5.9 * 1_048_576)
    expect(room).toBeLessThan(6 * 1_048_576)
    expect(await drive.access()).toEqual({ state: 'allowed', room })
    await server.setQuotaLimit(1)
    expect(await drive.access()).toEqual({ state: 'allowed', room: 0 })
    expect(await tab({ files: { quota: () => Promise.reject(new Error('offline')) } }).drive.access()).toEqual({ state: 'allowed' })
  })

  test('keeps nothing of a no, and may be asked again', async () => {
    const { tab } = world()
    const { drive, question } = tab()
    question.mockResolvedValueOnce(false)
    expect(await drive.ask()).toEqual({ state: 'ask' })
    expect(await stateOf(tab().drive.access())).toBe('ask')
    expect(await stateOf(drive.ask())).toBe('allowed')
  })

  test('is asked again once the yes was taken back, on any device', async () => {
    const { tab, drive, question } = await allowed()
    const other = tab()
    expect(await stateOf(other.drive.access())).toBe('allowed')
    await createApps(other.app.state().session!.library, { now: () => 9 }).remove(RIPPLE.id)
    expect(await stateOf(drive.access())).toBe('ask')
    expect(await stateOf(drive.ask())).toBe('allowed')
    expect(question).toHaveBeenCalledTimes(2)
  })

  test('comes after signing in and unlocking, one step after the other', async () => {
    const { tab } = world()
    const { drive, question, device } = tab({ account: null, locked: true })
    expect(await drive.access()).toEqual({ state: 'signed-out' })
    expect(await stateOf(drive.ask())).toBe('allowed')
    expect(device.currentAccount()).not.toBe(null)
    expect(question).toHaveBeenCalledTimes(1)
  })

  test('comes after signing in, also when FKN tells of the account once more while Drive reads it', async () => {
    const { tab } = world()
    const slow = tab({ account: null, signIn: device => ({
      login: async () => {
        const done = await device.account.login()
        setTimeout(() => void device.signIn(device.currentAccount()!), 0)
        return done
      },
      info: async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
        return device.account.info()
      },
    }) })
    expect(await stateOf(slow.drive.ask())).toBe('allowed')
    expect(slow.question).toHaveBeenCalledTimes(1)
  })

  test('is not answered for someone else who has signed in meanwhile', async () => {
    const { tab } = world()
    const { drive, question, device, app } = tab()
    question.mockImplementationOnce(async () => {
      const before = app.state().session
      await device.switchAccount('bob')
      await vi.waitFor(() => expect(app.state().session).not.toBe(before))
      return true
    })
    expect(await drive.ask()).toEqual({ state: 'ask' })
    expect([await stateOf(tab().drive.access()), await stateOf(tab({ account: 'bob' }).drive.access())]).toEqual(['ask', 'ask'])
  })

  // The frame lies over the app's page and takes every press until this answers.
  test('is answered also when the yes cannot be stored', async () => {
    const { drive, device, question } = world().tab()
    question.mockImplementationOnce(async () => {
      device.hold('files.write')
      vi.useFakeTimers()
      return true
    })
    const answer = drive.ask()
    await vi.waitFor(() => expect(device.held('files.write')).toBe(1))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await stateOf(answer)).toBe('allowed')
  })

  test('is not asked when signing in or unlocking is dismissed', async () => {
    const { tab } = world()
    const locked = tab({ locked: true, files: { unlock: async () => false } })
    expect([await locked.drive.access(), await locked.drive.ask()]).toEqual([{ state: 'locked' }, { state: 'locked' }])
    const out = tab({ account: null, signIn: () => ({ login: async () => false }) })
    expect(await out.drive.ask()).toEqual({ state: 'signed-out' })
    expect(locked.question).not.toHaveBeenCalled()
    expect(out.question).not.toHaveBeenCalled()
  })

  test('is not asked of a person whose files cannot be read', async () => {
    const away = world().tab({ files: { list: () => Promise.reject(new Error('offline')) } })
    expect([await away.drive.access(), await away.drive.ask()]).toEqual([{ state: 'unavailable' }, { state: 'unavailable' }])
    expect(away.question).not.toHaveBeenCalled()
  })

  test('is not asked, nor to sign in, while FKN does not say who is signed in', async () => {
    const login = vi.fn(async () => true)
    const away = world().tab({ signIn: () => ({ info: () => Promise.reject(new Error('away')), login }) })
    expect([await away.drive.access(), await away.drive.ask()]).toEqual([{ state: 'unavailable' }, { state: 'unavailable' }])
    expect([away.question, login].map(({ mock }) => mock.calls.length)).toEqual([0, 0])
  })

  test('follows the account: another person\'s yes counts for nothing', async () => {
    const { drive, device, app } = await allowed()
    const before = app.state().session
    await device.switchAccount('bob')
    await vi.waitFor(() => expect(app.state().session).not.toBe(before))
    expect(await stateOf(drive.access())).toBe('ask')
    expect(await drive.save(file('a.txt'))).toEqual({ refused: 'not-allowed' })
  })
})

describe('saving', () => {
  test('answers the id of the file, and how far it is', async () => {
    const { drive, library, server } = await allowed()
    const onProgress = vi.fn()
    const id = idOf(await drive.save(file('Sintel/a.txt'), { onProgress }))
    expect(library.view().nodes.get(id)?.name).toBe('a.txt')
    expect(onProgress.mock.calls).toEqual([[3]])
    expect(server.ownObjects('alice')).toHaveLength(1)
  })

  test('tells how far it is, and goes on when the app no longer listens', async () => {
    const { drive } = await allowed()
    const bytes = new Uint8Array(40 * 1_048_576)
    const told: number[] = []
    const large = file('large.bin', '', { size: bytes.byteLength, read: async (start, end) => bytes.subarray(start, end) })
    const onProgress = (saved: number) => {
      told.push(saved)
      return Promise.reject(new Error('closed')) as never
    }
    expect(await drive.save(large, { onProgress })).toHaveProperty('id')
    expect(told).toEqual([16, 32, 40].map(mebibytes => mebibytes * 1_048_576))
  })

  test.for([
    ['not-allowed', async ({ library }) => createApps(library, { now: () => 9 }).remove(RIPPLE.id)],
    ['full', async ({ server }) => server.setQuotaLimit(1)],
    ['full', async ({ server }) => server.setObjectCap(0)],
    ['unavailable', async ({ device }) => device.failNext('objects.put', 'unavailable')],
    ['unavailable', async ({ device }) => device.failNext('objects.put', 'denied')],
    ['unavailable', async ({ device }) => device.setLocked(true)],
  ] as [string, (world: Awaited<ReturnType<typeof allowed>>) => Promise<unknown>][])('is refused as %s', async ([refused, arrange]) => {
    const at = await allowed()
    // A locked account shows only when something has to be read.
    await createApps((await other(at)).library, { now: () => 3 }).allow('app2')
    await arrange(at)
    expect(await at.drive.save(file('a.txt'))).toEqual({ refused })
  })

  test('is refused as too large before anything is read', async () => {
    const { drive, server } = await allowed()
    await server.setQuotaLimit(1e15)
    const read = vi.fn()
    expect(await drive.save(file('a.bin', '', { size: 167_772_160_001, read }))).toEqual({ refused: 'too-large' })
    expect(read).not.toHaveBeenCalled()
  })

  test('is refused as stopped when the app stops it, whatever the storage says then', async () => {
    const { drive } = await allowed()
    const stop = new AbortController()
    const stopping = file('a.txt', 'one', { read: async () => {
      stop.abort()
      return new Uint8Array(3)
    } })
    expect(await drive.save(stopping, { signal: stop.signal })).toEqual({ refused: 'stopped' })
  })

  test('of many files goes three at a time and in order, and those that are stopped leave the queue at once', async () => {
    const { drive, device, server } = await allowed()
    const begun: string[] = []
    const stop = new AbortController()
    const release = device.hold('objects.put')
    const names = ['a', 'b', 'c', 'd', 'stopped', 'stopped', 'stopped', 'e']
    const saves = names.map(name => drive.save(file(`${name}.txt`, name, { read: async (start, end) => {
      begun.push(name)
      return new TextEncoder().encode(name).slice(start, end)
    } }), name === 'stopped' ? { signal: stop.signal } : {}))
    await vi.waitFor(() => expect(device.held('objects.put')).toBe(3))
    stop.abort()
    for (const stopped of saves.slice(4, 7)) expect(await stopped).toEqual({ refused: 'stopped' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(device.held('objects.put')).toBe(3)
    release()
    await Promise.all(saves)
    expect(begun.slice(0, 3).sort()).toEqual(['a', 'b', 'c'])
    expect(begun.slice(3).sort()).toEqual(['d', 'e'])
    expect(server.ownObjects('alice')).toHaveLength(5)
  })

  test('goes on by itself in the next hour when the uploads of this one are used up', async () => {
    const { drive, server, sleep } = await allowed()
    await server.setHourlyCreates(0)
    expect(await drive.save(file('a.txt'))).toHaveProperty('id')
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  // The first is refused only once its bytes are stored, the second would count as Drive's own small pictures.
  test.for([[['text/plain']], ['application/x-drive-pack']])('takes the type %j for none', async ([type]) => {
    const { drive, library } = await allowed()
    const id = idOf(await drive.save(file('a.txt', 'one', { type: type as string })))
    const node = library.view().nodes.get(id)
    expect(library.view().contents.get(node && isFile(node) ? node.contentId : '')?.mime).toBe('application/octet-stream')
  })

  test('is refused as unavailable for a person who is signed out', async () => {
    expect(await world().tab({ account: null }).drive.save(file('a.txt'))).toEqual({ refused: 'unavailable' })
  })

  test.for([{ path: 3 }, { size: -1 }, { size: 1.5 }, { modifiedAt: Number.NaN }, { modifiedAt: 8.7e15 }, { read: 'bytes' }])('throws at an app that hands over %j', async fields => {
    const { drive } = await allowed()
    await expect(drive.save(file('a.txt', 'one', fields as unknown as Partial<FileToSave>))).rejects.toThrow('drive: save takes')
  })
})

/** Another device of the same account, with its library read. */
const other = async ({ tab }: Awaited<ReturnType<typeof allowed>>) => {
  const made = tab()
  await made.drive.access()
  return { ...made, library: made.app.state().session!.library }
}

describe('a saved file', () => {
  test('is there, in the trash or gone, and has an address in Drive while it is not gone', async () => {
    const { drive, library } = await allowed()
    const [kept, trashed, gone] = [idOf(await drive.save(file('Sintel/a.txt'))), idOf(await drive.save(file('b.txt'))), idOf(await drive.save(file('c.txt')))]
    const folder = library.view().nodes.get(kept)!.parentId!
    expect(await drive.save(file('Sintel/a.txt'))).toEqual({ id: kept, folder })
    await library.commit([{ e: 'file', id: trashed, g: 'trash', v: 9 }, { e: 'file', id: gone, g: 'dead', v: true }])
    expect(await drive.saved([kept, folder, trashed, gone, 'unknown'])).toEqual({ [kept]: 'there', [folder]: 'there', [trashed]: 'trash', [gone]: 'gone', unknown: 'gone' })
    expect(await drive.link(kept)).toBe(`https://drive.fkn.app/files?item=${kept}`)
    expect(await drive.link(folder)).toBe(`https://drive.fkn.app/files/${folder}`)
    expect(await drive.link(gone)).toBe(null)
  })

  test('is gone once Drive has no copy of it left, and then it can be saved again', async () => {
    const { drive, library } = await allowed()
    const id = idOf(await drive.save(file('a.txt')))
    const node = library.view().nodes.get(id)
    await library.commit([{ e: 'content', id: node && isFile(node) ? node.contentId : '', g: 'replica', k: FKN_BACKEND, v: null }])
    expect([await drive.saved([id]), await drive.link(id)]).toEqual([{ [id]: 'gone' }, null])
    expect(idOf(await drive.save(file('a.txt')))).not.toBe(id)
  })

  test('is told of to nobody the person does not allow', async () => {
    const { tab, drive, library } = await allowed()
    const id = idOf(await drive.save(file('a.txt')))
    await createApps(library, { now: () => 9 }).remove(RIPPLE.id)
    expect([await drive.saved([id]), await drive.link(id)]).toEqual([null, null])
    const out = tab({ account: null })
    expect([await out.drive.saved([id]), await out.drive.link(id)]).toEqual([null, null])
  })
})
