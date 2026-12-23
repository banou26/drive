// The UI shows the library's status, so every way the account can refuse a read or a write has to land on one.
import { describe, expect, test } from 'vite-plus/test'

import { FORMAT_VERSION, LOG_PREFIX, ROOT_PATH } from '../../src/domain/ops'
import { encodeRoot } from '../../src/library/codec'
import { ACCOUNT, file, folder, until, world } from './helpers'

describe('status', () => {
  test('starts loading and is ready after a sync', async () => {
    const { device, open } = world()
    const library = open(device().files)
    expect(library.status()).toBe('loading')
    expect(library.libraryId()).toBe(null)
    let calls = 0
    library.subscribe(() => calls++)
    await library.sync()
    expect(library.status()).toBe('ready')
    expect(library.libraryId()).toMatch(/^[0-9a-f-]{36}$/)
    expect(calls).toBeGreaterThan(0)
  })

  test('signed out', async () => {
    const { device, open } = world()
    const library = open(device(null).files)
    await library.sync()
    expect(library.status()).toBe('signed-out')
  })

  test('locked, then unlock makes it ready', async () => {
    const { device, open } = world()
    const library = open(device(ACCOUNT, true).files)
    await library.sync()
    expect(library.status()).toBe('locked')
    await library.unlock()
    expect(library.status()).toBe('ready')
  })

  test('a flush refused as locked keeps its batch and stores it after unlock', async () => {
    const { device, open, paths } = world()
    const deviceA = device()
    const library = open(deviceA.files, { writer: 'writerA01' })
    await library.sync()
    await deviceA.setLocked(true)
    let stored = false
    const committed = library.commit(folder('d1')).then(() => {
      stored = true
    })
    await until(library, () => library.status() === 'locked')
    expect(library.status()).toBe('locked')
    expect(stored).toBe(false)
    expect(library.pending()).toBe(true)
    await library.unlock()
    await committed
    expect(library.status()).toBe('ready')
    expect(paths().filter(path => path.startsWith(LOG_PREFIX))).toEqual(['v2/log/writerA01/00000001'])
  })

  test('a refused flush shows its code as the problem until the retry stores it', async () => {
    const { device, open } = world()
    const deviceA = device()
    const library = open(deviceA.files)
    await library.sync()
    const seen: (string | null)[] = []
    library.subscribe(() => seen.push(library.problem()))
    expect(library.problem()).toBe(null)
    deviceA.failNext('files.write', 'quota')
    const committed = library.commit(folder('d1'))
    await until(library, () => library.problem() !== null)
    expect(library.problem()).toBe('quota')
    expect(seen).toContain('quota')
    expect(library.pending()).toBe(true)
    await library.sync()
    await committed
    expect(library.problem()).toBe(null)
    expect(seen.at(-1)).toBe(null)
  })

  test('retired', async () => {
    const { device, open, server } = world()
    await open(device().files).sync()
    await server.setRetired(ACCOUNT, ROOT_PATH)
    const library = open(device().files)
    await library.sync()
    expect(library.status()).toBe('retired')
  })

  test('unsupported when the root is a newer version, and nothing is written', async () => {
    const { device, open, paths } = world()
    const deviceA = device()
    await deviceA.files.write(ROOT_PATH, encodeRoot({ v: FORMAT_VERSION + 1, libraryId: 'future' }))
    const library = open(deviceA.files)
    await library.sync()
    expect(library.status()).toBe('unsupported')
    const committed = library.commit(folder('d1')).catch((error: unknown) => error)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(paths()).toEqual([ROOT_PATH])
    library.close()
    expect(await committed).toBeInstanceOf(Error)
  })

  test('unreachable, then the next sync recovers', async () => {
    const { device, open } = world()
    const deviceA = device()
    const library = open(deviceA.files)
    deviceA.failNext('files.list', 'unavailable')
    await library.sync()
    expect(library.status()).toBe('unreachable')
    await library.sync()
    expect(library.status()).toBe('ready')
  })
})

describe('the api', () => {
  test('view stays the same object until something changes', async () => {
    const { device, open } = world()
    const library = open(device().files)
    await library.sync()
    const before = library.view()
    await library.sync()
    expect(library.view()).toBe(before)
    await library.commit(folder('d1'))
    expect(library.view()).not.toBe(before)
  })

  test('sync is single flight', async () => {
    const { device, open } = world()
    const deviceA = device()
    let lists = 0
    const library = open({
      ...deviceA.files,
      list: () => {
        lists++
        return deviceA.files.list()
      },
    })
    await Promise.all([library.sync(), library.sync(), library.sync(), library.sync()])
    expect(lists).toBe(2)
  })

  test('a draft that does not form a valid op is refused before it is applied', async () => {
    const { device, open } = world()
    const library = open(device().files)
    await library.sync()
    await expect(library.commit([{ e: 'folder', id: 'a/b', g: 'born', v: 1 }])).rejects.toThrow()
    expect(library.view().nodes.size).toBe(0)
    expect(library.pending()).toBe(false)
  })

  test('a copy is taken off as it was known, whatever the clock says: one that another device has named there by then stays', async () => {
    const { device, open, server } = world()
    const a = open(device().files)
    const b = open(device().files, { now: () => server.time() + 60_000 })
    const copyAt = (locator: string | null) =>
      [{ e: 'content', id: 'c-f1', g: 'replica', k: 'box', v: locator === null ? null : { locator, encrypted: false, storedSize: 3 } } as const]
    const seen = async () => {
      for (const library of [a, b, a]) await library.sync()
      return [a, b].map(library => library.view().contents.get('c-f1')?.replicas.map(({ locator }) => locator))
    }
    await a.sync()
    await a.commit([...file('f1'), ...copyAt('a.txt')])
    await b.sync()
    await a.commit(copyAt('b.txt'))
    await b.commit(copyAt(null))
    expect(b.view().contents.get('c-f1')?.replicas).toEqual([])
    expect(await seen()).toEqual([['b.txt'], ['b.txt']])
    await b.commit(copyAt(null))
    expect(await seen()).toEqual([[], []])
    await a.commit(copyAt('c.txt'))
    expect(await seen()).toEqual([['c.txt'], ['c.txt']])
  })

  test('close rejects waiting commits', async () => {
    const { device, open } = world()
    const library = open(device().files)
    const committed = library.commit(folder('d1'))
    library.close()
    await expect(committed).rejects.toThrow()
  })
})
