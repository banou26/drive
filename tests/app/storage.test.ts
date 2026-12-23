// Removing a storage or emptying one cannot be undone, so each command refuses whenever it would leave a file with no
// copy, or a share link with nothing behind it.
import type { Draft } from '../../src/domain/ops'
import type { Library } from '../../src/library/library'

import { describe, expect, test } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { createStorage } from '../../src/app/storage'
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { FKN_BACKEND, PACK_MIME } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { ACCOUNT, KEY } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld } from '../transfer/storage-rig'

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  return { w, d }
}

describe('settings', () => {
  test('a storage keeps its kind and its mode, and a gone one is refused', async () => {
    const { d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await expect(d.storage.update(id, dav('Box', false))).rejects.toThrow('keeps its kind and its mode')
    await expect(d.storage.update(id, { kind: 'local', name: 'Box', encrypted: true, mirror: false })).rejects.toThrow('keeps its kind and its mode')
    const site = { kind: 'site', name: 'Files', provider: 'google-drive', jar: 'native', folder: 'FKN Drive', encrypted: true, mirror: false } as const
    const siteId = await d.storage.add(site)
    await expect(d.storage.update(siteId, { ...site, jar: 'persistent' })).rejects.toThrow('keeps its service and its session')
    await expect(d.storage.update(siteId, { ...site, provider: 'memory' })).rejects.toThrow('keeps its service and its session')
    await d.storage.update(siteId, { ...site, name: 'Renamed', mirror: true })
    await expect(d.storage.update('gone', dav('Box', true))).rejects.toThrow('gone')
    await expect(d.storage.setPrimary('gone')).rejects.toThrow('gone')
    await expect(d.storage.setMirror('gone', true)).rejects.toThrow('gone')
    await d.storage.update(id, dav('Renamed', true))
    await d.storage.setMirror(id, true)
    expect(d.library.view().backends.get(id)).toMatchObject({ name: 'Renamed', mirror: true, encrypted: true })
    await d.storage.setPrimary(id)
    await d.storage.setFknMirror(true)
    expect(d.library.view().storage).toEqual({ primary: id, fknMirror: true })
  })
})

describe('remove', () => {
  test('refuses the primary', async () => {
    const { d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(id)
    await expect(d.storage.remove(id)).rejects.toThrow('default storage')
  })

  test('refuses while live contents have their only copy there, and says how many', async () => {
    const { d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.txt', 'one', [id])
    await d.addFile('f2', 'b.txt', 'two', [id])
    await d.addFile('f3', 'c.txt', 'three', [id, FKN_BACKEND])
    await d.addFile('f4', 'd.txt', 'four', [id])
    await d.library.commit([{ e: 'file', id: 'f4', g: 'trash', v: 5 }])
    await expect(d.storage.remove(id)).rejects.toMatchObject({ count: 2 })
    expect(d.library.view().backends.has(id)).toBe(true)
  })

  test('refuses while it cannot hear of what another device did, and then for the file that has its last copy there now', async () => {
    const { w, d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.txt', 'one', [id, FKN_BACKEND])
    let out = true
    const away = await w.device({ files: files => ({ ...files, list: () => (out ? Promise.reject(platformError('unavailable', 'offline')) : files.list()) }) })
    out = false
    await away.library.sync()
    await createProviders(d.parts).set('f1', FKN_BACKEND, false)
    out = true
    await expect(away.storage.remove(id)).rejects.toThrow('Storage cannot be reached.')
    out = false
    await expect(away.storage.remove(id)).rejects.toMatchObject({ count: 1 })
  })

  test('a pack that exists only there does not hold the storage back', async () => {
    const { d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.png', 'one', [id, FKN_BACKEND])
    await d.library.commit([
      { e: 'content', id: 'pack1', g: 'blob', v: { size: 2, mime: PACK_MIME, key: KEY } },
      { e: 'content', id: 'pack1', g: 'replica', k: id, v: { locator: 'objects/p', encrypted: true, storedSize: 2 } },
      { e: 'content', id: 'c-f1', g: 'thumbs', v: { grid: { pack: 'pack1', offset: 0, length: 2 }, tint: '#000000' } },
    ])
    await d.storage.remove(id)
    expect(d.library.view().backends.has(id)).toBe(false)
  })

  test('forgets the storage and its copies in one commit and leaves the remote objects', async () => {
    const { w, d } = await setup()
    const id = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.txt', 'one', [id, FKN_BACKEND])
    await d.addFile('f2', 'b.txt', 'two', [id])
    await d.library.commit([{ e: 'file', id: 'f2', g: 'trash', v: 5 }])
    const before = pathsOf(w.storeOf(id))
    await d.storage.remove(id)
    expect(d.library.view().backends.has(id)).toBe(false)
    expect(replicaOn(d.library, 'c-f1', id)).toBeUndefined()
    expect(replicaOn(d.library, 'c-f2', id)).toBeUndefined()
    expect(pathsOf(w.storeOf(id))).toEqual(before)
    expect(before).toHaveLength(2)
    expect(await d.read('a.txt')).toBe('one')
  })
})

describe('evacuate', () => {
  test('refuses a target of the settings', async () => {
    const { d } = await setup()
    const mirror = await d.storage.add(dav('Mirror', true, true))
    await expect(d.storage.evacuate(FKN_BACKEND)).rejects.toThrow('still in use')
    await expect(d.storage.evacuate(mirror)).rejects.toThrow('still in use')
  })

  test('drops FKN copies held elsewhere, keeps sole copies and the copies share links point at', async () => {
    const { w, d } = await setup()
    const primary = await d.storage.add(dav('Box', true))
    await d.addFile('f1', 'a.txt', 'both', [FKN_BACKEND, primary])
    await d.addFile('f2', 'b.txt', 'fkn only', [FKN_BACKEND])
    await d.addFile('f3', 'c.txt', 'shared', [FKN_BACKEND, primary])
    await d.library.commit([{ e: 'file', id: 'f3', g: 'share', v: 1 }])
    await d.storage.setPrimary(primary)
    const dropped = replicaOn(d.library, 'c-f1', FKN_BACKEND)!.locator
    expect(await d.storage.evacuate(FKN_BACKEND)).toEqual({ removed: 1, kept: 2 })
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(replicaOn(d.library, 'c-f2', FKN_BACKEND)).toBeDefined()
    expect(replicaOn(d.library, 'c-f3', FKN_BACKEND)).toBeDefined()
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).not.toContain(dropped)
    expect(w.server.objectUrls(ACCOUNT)).toHaveLength(2)
    expect(await d.read('a.txt')).toBe('both')
  })

  test.for([['at once', true], ['one after the other', false]] as const)('of two devices that empty the two storages of a file %s, one leaves it there', async ([, together]) => {
    const { w, d } = await setup()
    const [one, two] = [await d.storage.add(dav('One', false)), await d.storage.add(dav('Two', false))]
    await d.addFile('f1', 'a.txt', 'one', [one, two])
    const away = await w.device()
    const emptying = d.storage.evacuate(one)
    if (!together) await emptying
    await Promise.all([emptying, away.storage.evacuate(two)])
    for (const each of [d, away]) {
      await each.library.sync()
      await each.pass()
    }
    expect(await d.read('a.txt')).toBe('one')
  })

  test('of two devices that empty one storage at once, the second does not say that it kept what the first has seen to', async () => {
    const { w, d } = await setup()
    const nas = await d.storage.add(dav('Nas', false))
    await d.addFile('f1', 'a.txt', 'one', [FKN_BACKEND, nas])
    const away = await w.device()
    let first: Promise<unknown> | undefined
    const library: Library = { ...away.library, sync: () => (first ??= d.storage.evacuate(nas)).then(() => away.library.sync()) }
    const { evacuate } = createStorage({ library, backends: away.backends }, { relay: away.platform.relay, handles: createMemoryLocalHandles() })
    expect([await evacuate(nas), await first]).toEqual([{ removed: 1, kept: 0 }, { removed: 1, kept: 0 }])
  })

  // It marks the copies first, and the tab can be closed before the rest.
  test('asked for again after the tab was closed half way, it leaves no mark that keeps a file from being copied there later', async () => {
    const { w, d: first } = await setup()
    const nas = await first.storage.add(dav('Nas', false))
    for (const id of ['f1', 'f2']) await first.addFile(id, `${id}.txt`, id, [FKN_BACKEND, nas])
    const marked = Promise.withResolvers<void>()
    const library: Library = { ...first.library, commit: drafts => first.library.commit(drafts).then(() => {
      first.library.close()
      marked.resolve()
      return new Promise<never>(() => {})
    }) }
    void createStorage({ library, backends: first.backends }, { relay: first.platform.relay, handles: createMemoryLocalHandles() }).evacuate(nas)
    await marked.promise
    const d = await w.device()
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([nas])
    expect(await d.storage.evacuate(nas)).toEqual({ removed: 2, kept: 0 })
    await d.pass()
    await d.storage.setMirror(nas, true)
    await d.pass()
    expect(['f1', 'f2'].map(id => replicaOn(d.library, `c-${id}`, nas)?.locator)).toEqual(['f1.txt', 'f2.txt'])
  })

  test('commits at most 200 drops at once', async () => {
    const { d } = await setup()
    const other = await d.storage.add(dav('Other', true))
    const drafts: Draft[] = Array.from({ length: 201 }, (_, index): Draft[] => [
      { e: 'content', id: `c${index}`, g: 'blob', v: { size: 1, mime: 'text/plain', key: KEY } },
      { e: 'content', id: `c${index}`, g: 'replica', k: FKN_BACKEND, v: { locator: `https://cdn.fkn.app/${index}`, encrypted: true, storedSize: 1 } },
      { e: 'content', id: `c${index}`, g: 'replica', k: other, v: { locator: `objects/${index}`, encrypted: true, storedSize: 1 } },
    ]).flat()
    await d.library.commit(drafts)
    const sizes: number[] = []
    const library: Library = { ...d.library, commit: batch => {
      sizes.push(batch.filter(draft => draft.g === 'replica' && draft.v === null).length)
      return d.library.commit(batch)
    } }
    const storage = createStorage({ library, backends: d.backends }, { relay: d.platform.relay, handles: createMemoryLocalHandles() })
    expect(await storage.evacuate(other)).toEqual({ removed: 201, kept: 0 })
    expect(sizes.filter(Boolean)).toEqual([200, 1])
    expect(drafts.every(({ id }) => d.library.view().contents.get(id)?.replicas.length === 1)).toBe(true)
  })
})

describe('local folders', () => {
  test('a folder is chosen, then allowed, before the storage is ready, and each step asks for a pass', async () => {
    const { d } = await setup()
    const handles = createMemoryLocalHandles()
    let changed = 0
    const storage = createStorage(d.parts, { relay: d.platform.relay, handles, changed: () => void changed++ })
    const id = await storage.add({ kind: 'local', name: 'Disk', encrypted: false, mirror: false })
    const box = await storage.add(dav('Box', true))
    expect(await storage.status(box)).toBe('ready')
    expect(await storage.status(id)).toBe('needs-folder')
    expect(await storage.test({ id, kind: 'local', name: 'Disk', encrypted: false, mirror: false })).toEqual({ ok: false, reason: 'denied' })
    let state: PermissionState = 'prompt'
    const handle = {
      kind: 'directory',
      queryPermission: async () => state,
      requestPermission: async () => {
        state = 'granted'
        return state
      },
    } as unknown as FileSystemDirectoryHandle
    await storage.linkFolder(id, handle)
    expect(changed).toBe(1)
    expect(await storage.status(id)).toBe('needs-permission')
    expect(await storage.allow(id)).toBe(true)
    expect(changed).toBe(2)
    expect(await storage.status(id)).toBe('ready')
  })
})
