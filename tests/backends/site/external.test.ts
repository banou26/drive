// A site storage is added like any other, so the registry must build it into the same external backend: sealed objects
// the service only ever sees as random names, or readable files at their tree paths, and a status the screens can show
// when this device has to sign in there again.
import type { Seen } from '../../../src/backends/site/session'
import type { BackendEntry, LibraryView } from '../../../src/domain/types'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { createStorage } from '../../../src/app/storage'
import { createMemoryLocalHandles } from '../../../src/backends/local-handles'
import { createBackends } from '../../../src/backends/registry'
import { createSeen } from '../../../src/backends/site/session'
import { readAll } from '../../../src/crypto/bytes'
import { HEADER_SIZE, newKey, TAG_SIZE } from '../../../src/crypto/dkc1'
import { emptyView } from '../../../src/domain/view'
import { createFakeFrames } from '../../fake/frames'
import { world } from '../../library/helpers'
import { MEMORY_PROVIDER } from './memory-provider'
import { createMemoryService, SERVICE_ORIGIN } from '../../fake/memory-service'
import { mount, mounted } from './rig'

const relay = { fetch: () => Promise.reject(new Error('unused')) }

/** The memory service as a provider that does not work in the browser's own session. */
const PLAIN = { ...MEMORY_PROVIDER, id: 'plain', name: 'Plain Files', native: undefined }

const site = (id: string, encrypted: boolean, provider = 'memory'): BackendEntry =>
  ({ id, kind: 'site', name: 'Files', provider, jar: 'persistent', folder: 'Drive', encrypted, mirror: false })

const viewWith = (...entries: BackendEntry[]): LibraryView =>
  ({ ...emptyView(), backends: new Map(entries.map(entry => [entry.id, entry])) })

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/** `signedInBefore` is what every site storage of this device remembers at the start. */
const setup = (signedInBefore = true) => {
  const flags = new Map<string, Seen>()
  const seen = (id: string) => flags.get(id) ?? flags.set(id, createSeen(signedInBefore)).get(id) as Seen
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: service.fetch })
  const sites = { frames: fake.frames, mount, providers: new Map([['memory', MEMORY_PROVIDER], ['plain', PLAIN]]), seen }
  const registry = createBackends({ objects: {} as never, relay, handles: createMemoryLocalHandles(), sites })
  closers.push(() => {
    registry.close()
    fake.closeAll()
  })
  return { service, fake, sites, registry }
}

const byteAt = (offset: number) => (offset * 7) & 255
const patterned = (size: number) => Uint8Array.from({ length: size }, (_, index) => byteAt(index))

describe('a site backend from the registry', () => {
  test('encrypted, the service holds only objects/<storage id>-<hex> names, and a ranged read fetches only what it covers', async () => {
    const { service, registry } = setup()
    const backend = registry.for(viewWith(site('s1', true))).get('s1')!
    const key = newKey()
    const plain = patterned(3 * 1_048_576)
    const { replica } = await backend.put(new Blob([plain]), { key, place: { path: 'Photos/a.bin', tag: 't1' } })
    expect(replica.locator).toMatch(/^objects\/s1-[0-9a-f]{32}$/)
    expect(service.files()).toEqual([`Drive/${replica.locator}`])
    expect(new TextDecoder().decode(service.bytes(`Drive/${replica.locator}`)!.subarray(0, 4))).toBe('DKC1')
    service.state.served = 0
    const source = await backend.open(replica, key)
    const read = await readAll(source.read(2_000_000, 2_000_100))
    expect(read).toEqual(plain.slice(2_000_000, 2_000_100))
    expect(service.state.served).toBe(HEADER_SIZE + 1_048_576 + TAG_SIZE)
  })

  test('readable, the service holds the file at its tree path', async () => {
    const { service, registry } = setup()
    const backend = registry.for(viewWith(site('s2', false))).get('s2')!
    const { replica } = await backend.put(new Blob(['hello']), { place: { path: 'Photos/a.txt', tag: 't1' } })
    expect(replica.locator).toBe('Photos/a.txt')
    expect(service.files()).toEqual(['Drive/Photos/a.txt'])
    expect(new TextDecoder().decode(await readAll((await backend.open(replica, newKey())).read(0, 5)))).toBe('hello')
  })

  test('a provider this build does not know rejects not-found and attaches nothing', async () => {
    const { fake, registry } = setup()
    const backend = registry.for(viewWith(site('s3', true, 'nowhere'))).get('s3')!
    await expect(backend.put(new Blob(['x']))).rejects.toMatchObject({ code: 'not-found' })
    await expect(backend.list()).rejects.toMatchObject({ code: 'not-found' })
    expect(fake.counts.attaches).toBe(0)
  })

  const storageOver = async (signedInBefore = true) => {
    const rig = setup(signedInBefore)
    const shared = world()
    const library = shared.open(shared.device().files)
    await library.sync()
    const backends = () => rig.registry.for(library.view())
    const storage = createStorage({ library, backends }, { relay, handles: createMemoryLocalHandles(), sites: rig.sites, site: rig.registry.site })
    const add = (provider = 'memory', jar: 'persistent' | 'native' = 'persistent') =>
      storage.add({ kind: 'site', name: 'Files', provider, jar, folder: 'Drive', encrypted: true, mirror: false })
    return { ...rig, backends, storage, add }
  }

  test('on a device that never signed in, nothing attaches the page until the sign-in, and a later sign-out reads signed out', async () => {
    const { fake, registry, backends, storage, add } = await storageOver(false)
    const id = await add()
    expect(await storage.status(id)).toBe('needs-sign-in')
    await expect(backends().get(id)!.put(new Blob(['x']))).rejects.toMatchObject({ code: 'denied' })
    expect([fake.counts.attaches, fake.counts.evaluates]).toEqual([0, 0])
    expect(await registry.site(id)!.signIn()).toBe('authed')
    expect([await storage.status(id), fake.counts.attaches]).toEqual(['ready', 1])
    fake.signOut()
    await expect(backends().get(id)!.put(new Blob(['x']))).rejects.toMatchObject({ code: 'denied' })
    expect(await storage.status(id)).toBe('signed-out')
  })

  test('storage.status never asks the service: a device that signed in before reads ready with nothing attached', async () => {
    const { fake, storage, add } = await storageOver()
    expect([await storage.status(await add()), fake.counts.attaches, fake.counts.evaluates]).toEqual(['ready', 0, 0])
  })

  test('an attach that fails removes the iframe it was given', async () => {
    const { sites, fake, backends, storage, add } = await storageOver()
    const id = await add()
    sites.frames = { ...fake.frames, attach: () => Promise.reject(new Error('The frame was refused.')) }
    const before = mounted.removed
    await expect(backends().get(id)!.put(new Blob(['x']))).rejects.toThrow()
    expect(mounted.removed).toBe(before + 1)
    expect(await storage.status(id)).toBe('ready')
  })

  test('storage.status answers no-service for a provider this build does not know, and lists the ones it knows', async () => {
    const { fake, storage, add } = await storageOver()
    expect(await storage.status(await add('nowhere'))).toBe('no-service')
    expect([fake.counts.attaches, storage.services]).toEqual([0, [
      { id: 'memory', name: 'Memory Files', native: true },
      { id: 'plain', name: 'Plain Files', native: false },
    ]])
  })

  test('a storage on the browser\'s own session in a service that does not work there is one this build does not know', async () => {
    const { fake, backends, storage, add } = await storageOver(false)
    const id = await add('plain', 'native')
    expect(await storage.status(id)).toBe('no-service')
    await expect(backends().get(id)!.put(new Blob(['x']))).rejects.toMatchObject({ code: 'not-found' })
    await expect(storage.signIn(id)).rejects.toThrow('This storage cannot be signed in to here.')
    expect([fake.counts.attaches, fake.counts.windows]).toEqual([0, 0])
    const served = await add('memory', 'native')
    expect(await storage.status(served)).toBe('needs-sign-in')
    expect(await storage.status(await add('plain'))).toBe('needs-sign-in')
  })

  test('storage.signIn opens the service\'s sign-in window in the caller\'s turn, and answers how it ended', async () => {
    const { fake, storage, add } = await storageOver(false)
    const id = await add()
    expect(await storage.status(id)).toBe('needs-sign-in')
    for (const outcome of ['blocked', 'unsupported', 'not-ready', 'failed'] as const) {
      fake.nextSignIn(outcome)
      expect(await storage.signIn(id), outcome).toBe(outcome)
    }
    fake.signOut()
    fake.nextSignIn('closed')
    expect(await storage.signIn(id)).toBe('closed')
    expect([await storage.status(id), fake.counts.attaches]).toEqual(['needs-sign-in', 1])
    fake.signIn()
    const signing = storage.signIn(id)
    expect(fake.counts.signIns).toHaveLength(6)
    expect(await signing).toBe('authed')
    expect(await storage.status(id)).toBe('ready')
    await expect(storage.signIn('gone')).rejects.toThrow('This storage cannot be signed in to here.')
  })
})
