// Every byte Drive keeps goes through a backend, so its replica, its reads and its listing are what the library trusts.
import type { Backend, ByteSource } from '../../src/backends/port'
import type { Content, Replica } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend, sealedSize } from '../../src/backends/fkn'
import { openContent } from '../../src/backends/open'
import { FKN_BACKEND } from '../../src/domain/types'
import { errorCode, platformError } from '../../src/platform/port'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'

const text = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text()

const setup = () => {
  const server = createFakeServer()
  const device = createFakePlatform(server, { account: 'alice' })
  return { server, device, backend: createFknBackend(device.objects) }
}

describe('sealedSize', () => {
  test.for([
    [0, 28],
    [1, 29],
    [1_048_576, 1_048_604],
    [1_048_577, 1_048_633],
    [5 * 1_048_576, 5 * 1_048_576 + 140],
  ] as const)('%i bytes are stored as %i', ([size, stored]) => {
    expect(sealedSize(size)).toBe(stored)
  })
})

describe('the FKN backend', () => {
  test('round trips a put with its replica, key and progress', async () => {
    const { backend, server } = setup()
    const loaded: number[] = []
    const stored = await backend.put(new Blob(['hello drive']), { onProgress: value => loaded.push(value) })
    expect(backend.id).toBe(FKN_BACKEND)
    expect(stored.replica).toEqual({
      backendId: FKN_BACKEND,
      locator: expect.stringMatching(/^https:\/\/cdn\.fkn\.app\//),
      encrypted: true,
      storedSize: 11 + 28,
    })
    expect(stored.key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(server.state.objects.get(stored.replica.locator)?.key).toBe(stored.key)
    expect(loaded.at(-1)).toBe(11)
    const source = await backend.open(stored.replica, stored.key)
    expect(source.size).toBe(11)
    expect(await text(source.read(0, 11))).toBe('hello drive')
  })

  test('stores a stream of its declared size', async () => {
    const { backend, server } = setup()
    const loaded: number[] = []
    const stream = new Blob(['streamed bytes']).stream()
    const stored = await backend.put({ size: 14, stream }, { onProgress: value => loaded.push(value) })
    expect(stored.replica.storedSize).toBe(14 + 28)
    expect(server.state.objects.get(stored.replica.locator)?.size).toBe(14)
    expect(loaded.at(-1)).toBe(14)
    expect(await text((await backend.open(stored.replica, stored.key)).read(0, 14))).toBe('streamed bytes')
    await expect(backend.put({ size: 20, stream: new Blob(['short']).stream() })).rejects.toMatchObject({ code: 'invalid' })
  })

  test('uses the key it is given', async () => {
    const { backend } = setup()
    const key = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
    expect((await backend.put(new Blob(['x']), { key })).key).toBe(key)
  })

  test('reads a range', async () => {
    const { backend } = setup()
    const stored = await backend.put(new Blob(['0123456789']))
    const source = await backend.open(stored.replica, stored.key)
    expect(await text(source.read(2, 5))).toBe('234')
    expect(await text(source.read(9, 10))).toBe('9')
  })

  test('an empty file is stored as 28 bytes', async () => {
    const { backend } = setup()
    expect((await backend.put(new Blob([]))).replica.storedSize).toBe(28)
  })

  test('remove deletes the object and resolves for one already gone', async () => {
    const { backend, server } = setup()
    const stored = await backend.put(new Blob(['x']))
    await backend.remove(stored.replica)
    expect(server.state.objects.has(stored.replica.locator)).toBe(false)
    await backend.remove(stored.replica)
    await expect(backend.open(stored.replica, stored.key)).rejects.toMatchObject({ code: 'not-found' })
  })

  test('list walks every page', async () => {
    const { device, server } = setup()
    const pages: Array<string | undefined> = []
    const backend = createFknBackend({
      ...device.objects,
      list: options => {
        pages.push(options?.cursor)
        return device.objects.list({ ...options, limit: 2 })
      },
    })
    const locators: string[] = []
    for (let index = 0; index < 5; index++) locators.push((await backend.put(new Blob([`${index}`]))).replica.locator)
    const copies = await backend.list()
    expect(pages.length).toBe(3)
    expect(copies.map(copy => copy.locator).sort()).toEqual([...locators].sort())
    expect(copies.every(copy => copy.ready && copy.created === server.state.objects.get(copy.locator)?.created)).toBe(true)
  })

  test('list reports a copy still uploading as not ready', async () => {
    const { device, backend } = setup()
    const stream = new ReadableStream<Uint8Array>({ start: () => {} })
    const pending = device.objects.put(stream, { size: 4 })
    for (let step = 0; step < 50 && (await backend.list()).length === 0; step++) await Promise.resolve()
    expect((await backend.list()).map(copy => copy.ready)).toEqual([false])
    void pending.catch(() => {})
  })
})

const replica = (backendId: string, locator: string): Replica => ({ backendId, locator, encrypted: false, storedSize: 1 })

const fixed = (id: string, opened: string[], fails = false): Backend => ({
  id,
  put: () => Promise.reject(new Error('unused')),
  open: async target => {
    opened.push(target.locator)
    if (fails) throw platformError('unavailable', `${id} is down`)
    return { size: 1, read: () => new Blob([id]).stream() } satisfies ByteSource
  },
  remove: async () => {},
  list: async () => [],
})

const content = (replicas: Replica[]): Content => ({ id: 'c1', size: 1, mime: 'text/plain', key: 'k', replicas })

describe('openContent', () => {
  test('tries the replicas in order and answers the first that opens', async () => {
    const opened: string[] = []
    const backends = new Map([['a', fixed('a', opened, true)], ['b', fixed('b', opened)], ['c', fixed('c', opened)]])
    const source = await openContent(backends, content([replica('a', 'la'), replica('b', 'lb'), replica('c', 'lc')]))
    expect(opened).toEqual(['la', 'lb'])
    expect(await text(source.read(0, 1))).toBe('b')
  })

  test('skips a replica whose backend is missing', async () => {
    const opened: string[] = []
    const source = await openContent(new Map([['b', fixed('b', opened)]]), content([replica('x', 'lx'), replica('b', 'lb')]))
    expect(opened).toEqual(['lb'])
    expect(await text(source.read(0, 1))).toBe('b')
  })

  test('rejects with the last error', async () => {
    const opened: string[] = []
    const backends = new Map([['a', fixed('a', opened, true)], ['b', fixed('b', opened, true)]])
    await expect(openContent(backends, content([replica('a', 'la'), replica('b', 'lb')]))).rejects.toThrow('b is down')
  })

  test('rejects not-found when no replica can be tried', async () => {
    const error = await openContent(new Map(), content([replica('x', 'lx')])).catch((caught: unknown) => caught)
    expect(errorCode(error)).toBe('not-found')
    expect(errorCode(await openContent(new Map(), content([])).catch((caught: unknown) => caught))).toBe('not-found')
  })
})
