import type { Save } from '../../src/transfer/download'

import { describe, expect, test } from 'vite-plus/test'

import { createCrawl } from '../../src/app/crawl'
import { createProviders } from '../../src/app/providers'
import { createStorage } from '../../src/app/storage'
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { crawlPath } from '../../src/domain/crawl'
import { pathOf } from '../../src/domain/tree'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createLibrary } from '../../src/library/library'
import { platformError } from '../../src/platform/port'
import { collect } from '../../src/transfer/collect'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { missingCopies } from '../../src/transfer/policy'
import { purge } from '../../src/transfer/purge'
import { gate } from '../library/helpers'
import { dav, pathsOf, replicaOn, storageWorld, textAt } from '../transfer/storage-rig'

const encodeText = (text: string) => new TextEncoder().encode(text)

describe('crawl', () => {
  test('persists v2/crawl/ separately from v2/log/ and keeps external files out of collect()', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', true))
    w.storeOf(box).objects.set('Taxes/2025.txt', { bytes: encodeText('tax return'), modified: 1_700_000_001_000 })

    const crawl = createCrawl({
      ...d.parts,
      files: d.platform.files,
      status: d.storage.status,
      now: w.server.time,
    })
    await crawl.refresh(box)

    const listed = await d.platform.files.list()
    expect(listed.some(item => item.path === crawlPath(box))).toBe(true)
    expect(listed.filter(item => item.path.startsWith('v2/log/')).length).toBeGreaterThan(0)

    expect(crawl.view().byBackend.get(box)?.entries).toEqual([
      { path: 'Taxes/2025.txt', size: 10, modified: 1_700_000_001_000 },
    ])

    const reloaded = createCrawl({
      ...d.parts,
      files: d.platform.files,
      status: async () => 'signed-out',
      now: w.server.time,
    })
    await reloaded.load()
    expect(reloaded.view().byBackend.get(box)?.entries.map(entry => entry.path)).toEqual(['Taxes/2025.txt'])

    expect(await collect({ ...d.parts, journal: createMemoryJobStore() }, Date.now() + 14 * 24 * 60 * 60 * 1000)).toBe(0)
    expect(w.storeOf(box).objects.has('Taxes/2025.txt')).toBe(true)

    crawl.close()
    reloaded.close()
  })

  test('ensure skips backends whose status is not ready', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', true))
    const pending = await d.storage.add({ kind: 'site', name: 'GDrive', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false })
    w.storeOf(box).objects.set('note.txt', { bytes: encodeText('hi'), modified: 1_700_000_000_000 })

    let listedPending = 0
    d.wraps.set(pending, backend => {
      const inner = backend.crawl
      return {
        ...backend,
        crawl: inner
          ? {
              ...inner,
              list: () => {
                listedPending++
                return inner.list()
              },
            }
          : undefined,
      }
    })

    const crawl = createCrawl({
      ...d.parts,
      files: d.platform.files,
      status: id => Promise.resolve(id === pending ? 'needs-sign-in' : 'ready'),
      now: w.server.time,
    })
    await crawl.ensure()

    expect(listedPending).toBe(0)
    expect(crawl.view().byBackend.has(pending)).toBe(false)
    expect(crawl.view().byBackend.get(box)?.entries.map(entry => entry.path)).toEqual(['note.txt'])
    crawl.close()
  })

  test('a found file that has grown since it was listed is opened and downloaded whole', async () => {
    const w = storageWorld()
    const d = await w.device()
    const source = await d.storage.add(dav('Source', false))
    await w.storeOf(source).store.put('a.txt', new Blob(['one']))
    const saved: unknown[] = []
    const save: Save = async (name, { size, read }) => void saved.push([name, size, await new Response(read(new AbortController().signal)).text()])
    const crawl = createCrawl({ ...d.parts, save, files: d.platform.files, status: async () => 'ready', now: w.server.time })
    await crawl.refresh(source)
    await w.storeOf(source).store.put('a.txt', new Blob(['one, two']))
    expect((await crawl.open(source, 'a.txt')).size).toBe(8)
    await crawl.download(source, 'a.txt')
    expect(saved).toEqual([['a.txt', 8, 'one, two']])
    await expect(crawl.open(source, 'b.txt')).rejects.toMatchObject({ code: 'not-found' })
    crawl.close()
  })

  test('a change shows at once, is stored, and holds for a scan that is under way', async () => {
    const w = storageWorld()
    const d = await w.device()
    const nas = await d.storage.add(dav('Nas', false))
    for (const path of ['a.txt', 'b.txt']) await w.storeOf(nas).store.put(path, new Blob([path]))
    const crawl = createCrawl({ ...d.parts, files: d.platform.files, status: async () => 'ready', now: w.server.time })
    const shown = () => crawl.view().byBackend.get(nas)?.entries.map(({ path }) => path)
    const kept = async () => {
      const reloaded = createCrawl({ ...d.parts, files: d.platform.files, status: async () => 'signed-out', now: w.server.time })
      await reloaded.load()
      reloaded.close()
      return reloaded.view().byBackend.get(nas)?.entries.map(({ path }) => path)
    }
    crawl.change(nas, () => [])
    expect(shown()).toBeUndefined()
    await crawl.refresh(nas)
    let told = 0
    crawl.subscribe(() => void told++)
    crawl.change(nas, files => files.filter(({ path }) => path !== 'c.txt'))
    expect(told).toBe(0)
    crawl.change(nas, files => files.map(file => (file.path === 'a.txt' ? { ...file, path: 'c.txt' } : file)))
    expect([told, shown()]).toEqual([1, ['c.txt', 'b.txt']])
    await expect.poll(kept).toEqual(['c.txt', 'b.txt'])

    const [listing, change] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
      const found = await backend.crawl!.list()
      listing.resolve()
      await change.promise
      return found
    } } }))
    const scan = crawl.refresh(nas)
    await listing.promise
    crawl.change(nas, files => files.filter(({ path }) => path !== 'b.txt'))
    change.resolve()
    await scan
    expect([shown(), await kept()]).toEqual([['a.txt'], ['a.txt']])
    crawl.close()
  })

  test('of many changes in a row the last one is stored', async () => {
    const w = storageWorld()
    let hold: Promise<void> | null = null
    const writes: string[] = []
    const d = await w.device()
    const nas = await d.storage.add(dav('Nas', false))
    const files: typeof d.platform.files = { ...d.platform.files, write: async (path, bytes) => {
      writes.push(path)
      await hold
      return d.platform.files.write(path, bytes)
    } }
    const crawl = createCrawl({ ...d.parts, files, status: async () => 'ready', now: w.server.time })
    await crawl.refresh(nas)
    const held = Promise.withResolvers<void>()
    hold = held.promise
    writes.length = 0
    const add = (size: number) => crawl.change(nas, found => [...found, { path: `${size}.txt`, size, modified: 1 }])
    add(1)
    await expect.poll(() => writes.length).toBe(1)
    for (let size = 2; size <= 20; size++) add(size)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(writes.length).toBe(1)
    held.resolve()
    await expect.poll(async () => {
      const reloaded = createCrawl({ ...d.parts, files: d.platform.files, status: async () => 'signed-out', now: w.server.time })
      await reloaded.load()
      reloaded.close()
      return reloaded.view().byBackend.get(nas)?.entries.length
    }).toBe(20)
    expect(writes.length).toBe(2)
    crawl.close()
  })

  test('a file deleted for good while its storage is listed does not come back as one that was found there', async () => {
    const w = storageWorld()
    const d = await w.device()
    const nas = await d.storage.add(dav('Nas', false))
    await d.addFile('f1', 'private.txt', 'one', [nas])
    await w.storeOf(nas).store.put('found.txt', new Blob(['theirs']))
    d.wraps.set(nas, backend => ({ ...backend, crawl: { ...backend.crawl!, list: async () => {
      const found = await backend.crawl!.list()
      await purge(d.parts, ['f1'])
      await d.pass()
      return found
    } } }))
    const crawl = createCrawl({ ...d.parts, files: d.platform.files, status: async () => 'ready', now: w.server.time })
    await crawl.ensure()
    expect(pathsOf(w.storeOf(nas))).toEqual(['found.txt'])
    expect(crawl.view().byBackend.get(nas)?.entries.map(({ path }) => path)).toEqual(['found.txt'])
    crawl.close()
  })

  test('storage.remove drops persisted v2/crawl/ via onRemoved', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box = await d.storage.add(dav('Box', true))
    w.storeOf(box).objects.set('legacy.txt', { bytes: encodeText('old'), modified: 1_700_000_000_000 })

    const ref: { crawl: ReturnType<typeof createCrawl> | null } = { crawl: null }
    const storage = createStorage(d.parts, {
      relay: d.platform.relay,
      handles: createMemoryLocalHandles(),
      onRemoved: id => ref.crawl?.forgetBackend(id),
    })
    const crawl = createCrawl({
      ...d.parts,
      files: d.platform.files,
      status: storage.status,
      now: w.server.time,
    })
    ref.crawl = crawl

    await crawl.refresh(box)
    expect((await d.platform.files.list()).some(item => item.path === crawlPath(box))).toBe(true)
    await storage.remove(box)
    await expect.poll(async () => (await d.platform.files.list()).some(item => item.path === crawlPath(box))).toBe(false)
    expect(crawl.view().byBackend.has(box)).toBe(false)
    crawl.close()
  })

  test('deletes stale v2/crawl/ files when a backend was removed on another device', async () => {
    const w = storageWorld()
    const d1 = await w.device()
    const d2 = await w.device()
    const box = await d1.storage.add(dav('Box', true))
    w.storeOf(box).objects.set('old.txt', { bytes: encodeText('old'), modified: 1_700_000_000_000 })

    const crawl1 = createCrawl({
      ...d1.parts,
      files: d1.platform.files,
      status: d1.storage.status,
      now: w.server.time,
    })
    await crawl1.refresh(box)
    expect((await d1.platform.files.list()).some(item => item.path === crawlPath(box))).toBe(true)

    await d2.library.sync()
    await d2.storage.remove(box)
    await d1.library.sync()
    await expect.poll(async () => (await d1.platform.files.list()).some(item => item.path === crawlPath(box))).toBe(false)
    expect(crawl1.view().byBackend.has(box)).toBe(false)

    await d1.platform.files.write(crawlPath('deleted-id'), await d1.platform.files.read(crawlPath(box)).catch(() => new Uint8Array([1, 2])))
    await crawl1.load()
    await expect.poll(async () => (await d1.platform.files.list()).some(item => item.path === crawlPath('deleted-id'))).toBe(false)
    crawl1.close()
  })

  test('prefetch reads crawl files in parallel while sync is loading, avoids premature orphan pruning, and skips redundant list', async () => {
    const w = storageWorld()
    const d = await w.device()
    const box1 = await d.storage.add(dav('Box 1', true))
    const box2 = await d.storage.add(dav('Box 2', true))
    w.storeOf(box1).objects.set('one.txt', { bytes: encodeText('1'), modified: 1_700_000_000_000 })
    w.storeOf(box2).objects.set('two.txt', { bytes: encodeText('2'), modified: 1_700_000_000_000 })

    const seeder = createCrawl({ ...d.parts, files: d.platform.files, status: d.storage.status, now: w.server.time })
    await seeder.refresh()
    seeder.close()

    await d.platform.files.write(crawlPath('orphan-id'), new Uint8Array([1, 2, 3]))
    const seededEntries = await d.platform.files.list()
    const seededListing = new Map(seededEntries.map(entry => [entry.path, entry]))

    let lists = 0
    let activeCrawlReads = 0
    let maxCrawlReads = 0
    let releaseReads: () => void = () => {}
    let readyToRelease: () => void = () => {}
    const startedBoth = new Promise<void>(resolve => {
      readyToRelease = resolve
    })
    const gateRelease = new Promise<void>(resolve => {
      releaseReads = resolve
    })

    const statusRef: { value: 'loading' | 'ready' } = { value: 'loading' }
    const library = {
      ...d.library,
      status: () => statusRef.value,
    }
    const removed: string[] = []
    const crawl2 = createCrawl({
      ...d.parts,
      library,
      health: d.health,
      files: {
        ...d.platform.files,
        list: () => {
          lists++
          return d.platform.files.list()
        },
        read: async path => {
          if (path.startsWith('v2/crawl/') && path !== crawlPath('orphan-id')) {
            activeCrawlReads++
            maxCrawlReads = Math.max(maxCrawlReads, activeCrawlReads)
            if (activeCrawlReads >= 2) readyToRelease()
            await gateRelease
            activeCrawlReads--
          }
          return d.platform.files.read(path)
        },
        remove: async path => {
          removed.push(path)
          return d.platform.files.remove(path)
        },
      },
      status: async () => 'signed-out',
      now: w.server.time,
    })

    crawl2.prefetch(seededListing)
    await startedBoth
    expect(maxCrawlReads).toBeGreaterThanOrEqual(2)
    expect(removed).toEqual([])

    releaseReads()
    statusRef.value = 'ready'
    await crawl2.load()

    expect(lists).toBe(0)
    expect(crawl2.view().byBackend.get(box1)?.entries.map(e => e.path)).toEqual(['one.txt'])
    expect(crawl2.view().byBackend.get(box2)?.entries.map(e => e.path)).toEqual(['two.txt'])
    expect(removed).toContain(crawlPath('orphan-id'))
    crawl2.close()
  })

  test('later sync and prefetch on a ready library do not delete another device\'s newly added crawl file', async () => {
    const w = storageWorld()
    const dB = await w.device()
    const dA = await w.device()
    dA.library.close()

    const removed: string[] = []
    let crawlRef: ReturnType<typeof createCrawl> | null = null
    let started = false
    const libraryA = createLibrary({
      files: {
        ...dA.platform.files,
        remove: async path => {
          removed.push(path)
          return dA.platform.files.remove(path)
        },
      },
      now: w.server.time,
      onListing: listing => {
        if (!started) crawlRef?.prefetch(listing)
      },
    })
    const crawlA = createCrawl({
      library: libraryA,
      backends: () => new Map(),
      health: dA.health,
      files: {
        ...dA.platform.files,
        remove: async path => {
          removed.push(path)
          return dA.platform.files.remove(path)
        },
      },
      status: async () => 'signed-out',
      now: w.server.time,
    })
    crawlRef = crawlA
    const stop = libraryA.subscribe(() => {
      if (started || libraryA.status() !== 'ready') return
      started = true
      void crawlA.load().catch(() => {})
    })

    await libraryA.sync()
    expect(libraryA.status()).toBe('ready')

    const boxB = await dB.storage.add(dav('Box B', true))
    w.storeOf(boxB).objects.set('new.txt', { bytes: encodeText('hi'), modified: 1_700_000_000_000 })
    const seeder = createCrawl({ ...dB.parts, files: dB.platform.files, status: dB.storage.status, now: w.server.time })
    await seeder.refresh(boxB)
    seeder.close()

    const listingWithBoxB = new Map((await dA.platform.files.list()).map(entry => [entry.path, entry]))
    crawlA.prefetch(listingWithBoxB)
    await libraryA.sync()

    expect(removed).toEqual([])
    expect((await dA.platform.files.list()).some(item => item.path === crawlPath(boxB))).toBe(true)
    stop()
    crawlA.close()
    libraryA.close()
  })
})
