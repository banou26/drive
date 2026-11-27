// A site storage is added like any other, so the registry must build it into the same external backend: sealed objects
// the service only ever sees as random names, or readable files at their tree paths, and a status the screens can show
// when this device has to sign in there again.
import type { BackendEntry, LibraryView } from '../../../src/domain/types'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { createStorage } from '../../../src/app/storage'
import { createMemoryLocalHandles } from '../../../src/backends/local-handles'
import { createBackends } from '../../../src/backends/registry'
import { readAll } from '../../../src/crypto/bytes'
import { HEADER_SIZE, newKey, TAG_SIZE } from '../../../src/crypto/dkc1'
import { emptyView } from '../../../src/domain/view'
import { createFakeFrames } from '../../fake/frames'
import { world } from '../../library/helpers'
import { MEMORY_PROVIDER } from './memory-provider'
import { createMemoryService, SERVICE_ORIGIN } from './memory-service'
import { mount } from './rig'

const relay = { fetch: () => Promise.reject(new Error('unused')) }

const site = (id: string, encrypted: boolean, provider = 'memory'): BackendEntry =>
  ({ id, kind: 'site', name: 'Files', provider, jar: 'persistent', folder: 'Drive', encrypted, mirror: false })

const viewWith = (...entries: BackendEntry[]): LibraryView =>
  ({ ...emptyView(), backends: new Map(entries.map(entry => [entry.id, entry])) })

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const setup = () => {
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: service.fetch })
  const sites = { frames: fake.frames, mount, provider: (id: string) => (id === 'memory' ? MEMORY_PROVIDER : null) }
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
  test('encrypted, the service holds only objects/<hex> names, and a ranged read fetches only what it covers', async () => {
    const { service, registry } = setup()
    const backend = registry.for(viewWith(site('s1', true))).get('s1')!
    const key = newKey()
    const plain = patterned(3 * 1_048_576)
    const { replica } = await backend.put(new Blob([plain]), { key, place: { path: 'Photos/a.bin', tag: 't1' } })
    expect(replica.locator).toMatch(/^objects\/[0-9a-f]{32}$/)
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

  test('storage.status answers needs-sign-in while the session is signed out, and ready after a sign-in', async () => {
    const { fake, sites, registry } = setup()
    const shared = world()
    const library = shared.open(shared.device().files)
    await library.sync()
    const backends = () => registry.for(library.view())
    const storage = createStorage({ library, backends }, { relay, handles: createMemoryLocalHandles(), sites, site: registry.site })
    const id = await storage.add({ kind: 'site', name: 'Files', provider: 'memory', jar: 'persistent', folder: 'Drive', encrypted: true, mirror: false })
    expect(await storage.status(id)).toBe('ready')
    fake.signOut()
    await expect(backends().get(id)!.put(new Blob(['x']))).rejects.toMatchObject({ code: 'denied' })
    expect(await storage.status(id)).toBe('needs-sign-in')
    fake.signIn()
    const window = await fake.frames.window({ url: MEMORY_PROVIDER.signInUrl, domains: MEMORY_PROVIDER.domains, jar: 'persistent' })
    expect(await registry.site(id)!.signIn(window)).toBe(true)
    expect(await storage.status(id)).toBe('ready')
  })
})
