// Storage the person added holds either sealed objects, which must open only whole and unaltered, chunk by chunk, or
// readable files at their tree paths, which must never land on, or be counted as, someone else's file.
import type { BackendEntry } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { readAll } from '../../src/crypto/bytes'
import { cipherSize, HEADER_SIZE, newKey, TAG_SIZE } from '../../src/crypto/dkc1'
import { hashFile } from '../../src/crypto/sha256'
import { createExternalBackend } from '../../src/backends/external'
import { placePath, sanitizeSegment, taggedPath } from '../../src/backends/place'
import { createMemoryStore } from '../fake/raw'

const CHUNK = 1024
const FRAME = CHUNK + TAG_SIZE

const entry = (encrypted: boolean): BackendEntry =>
  ({ id: 'ext1', kind: 'webdav', name: 'Box', url: 'https://dav.example.test/files/', auth: null, encrypted, mirror: false })

const bytesOf = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 7) % 251)

const text = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await readAll(stream))

const sealed = () => {
  const memory = createMemoryStore()
  return { ...memory, backend: createExternalBackend(entry(true), memory.store, { chunkSize: CHUNK }) }
}

const readable = () => {
  const memory = createMemoryStore()
  return { ...memory, backend: createExternalBackend(entry(false), memory.store) }
}

describe('an encrypted backend', () => {
  test('stores a sealed object under objects/ and opens it back under the same key', async () => {
    const { backend, objects } = sealed()
    const plain = bytesOf(10_000)
    const key = newKey()
    const stored = await backend.put(new Blob([plain]), { key })
    expect(stored.key).toBe(key)
    expect(stored.replica).toMatchObject({ backendId: 'ext1', encrypted: true, storedSize: cipherSize(10_000, CHUNK) })
    expect(stored.replica.locator).toMatch(/^objects\/ext1-[0-9a-f]{32}$/)
    expect(objects.get(stored.replica.locator)?.bytes.subarray(0, 4)).toEqual(new TextEncoder().encode('DKC1'))
    const source = await backend.open(stored.replica, key)
    expect(source.size).toBe(10_000)
    expect(await readAll(source.read(0, 10_000))).toEqual(plain)
  })

  test('makes a key when none is given, and a stream of exactly its size is stored too', async () => {
    const { backend } = sealed()
    const stored = await backend.put({ size: 5, stream: new Blob(['hello']).stream() })
    expect(stored.key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await text((await backend.open(stored.replica, stored.key)).read(0, 5))).toBe('hello')
  })

  test('a ranged read fetches the header and only the chunks the range covers', async () => {
    const { backend, state } = sealed()
    const plain = bytesOf(10 * CHUNK)
    const key = newKey()
    const { replica } = await backend.put(new Blob([plain]), { key })
    state.served = 0
    const source = await backend.open(replica, key)
    expect(state.served).toBe(HEADER_SIZE)
    expect(await readAll(source.read(5 * CHUNK + 10, 5 * CHUNK + 20))).toEqual(plain.slice(5 * CHUNK + 10, 5 * CHUNK + 20))
    expect(state.served).toBe(HEADER_SIZE + FRAME)
    expect(await readAll(source.read(3 * CHUNK - 1, 4 * CHUNK + 1))).toEqual(plain.slice(3 * CHUNK - 1, 4 * CHUNK + 1))
    expect(state.served).toBe(HEADER_SIZE + 4 * FRAME)
  })

  test('a flipped byte rejects the read of its chunk with integrity, and the other chunks still read', async () => {
    const { backend, objects } = sealed()
    const plain = bytesOf(4 * CHUNK)
    const key = newKey()
    const { replica } = await backend.put(new Blob([plain]), { key })
    const object = objects.get(replica.locator)!
    object.bytes[HEADER_SIZE + 2 * FRAME + 5]! ^= 1
    const source = await backend.open(replica, key)
    await expect(readAll(source.read(2 * CHUNK + 1, 2 * CHUNK + 2))).rejects.toMatchObject({ code: 'integrity' })
    expect(await readAll(source.read(0, 10))).toEqual(plain.slice(0, 10))
  })

  test('another key does not open it', async () => {
    const { backend } = sealed()
    const { replica } = await backend.put(new Blob(['secret']), { key: newKey() })
    const source = await backend.open(replica, newKey())
    await expect(readAll(source.read(0, 6))).rejects.toMatchObject({ code: 'integrity' })
  })

  test('lists every object it stored, for collection, and nothing else in the store', async () => {
    const { backend, store } = sealed()
    const { replica } = await backend.put(new Blob(['a']))
    await store.put('Photos/mine.jpg', new Blob(['not ours']))
    expect((await backend.list()).map(copy => copy.locator)).toEqual([replica.locator])
    expect(backend.inPlace).toBeUndefined()
    expect(backend.move).toBeUndefined()
  })

  test('store rejections come out as platform codes', async () => {
    const { backend, state } = sealed()
    state.fail = 'blocked'
    await expect(backend.put(new Blob(['a']))).rejects.toMatchObject({ code: 'unavailable' })
    state.fail = 'denied'
    await expect(backend.list()).rejects.toMatchObject({ code: 'denied' })
    state.fail = 'too-large'
    await expect(backend.put(new Blob(['a']))).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('256 MiB') })
  })
})

describe('a readable backend', () => {
  const place = (path: string, tag: string) => ({ path, tag })

  test('stores the file at its tree path, made safe', async () => {
    const { backend, objects } = readable()
    const { replica } = await backend.put(new Blob(['one']), { place: place('Docs/../a\u0001.txt', 't1') })
    expect(replica).toMatchObject({ backendId: 'ext1', locator: 'Docs/unnamed/a_.txt', encrypted: false, storedSize: 3 })
    expect(new TextDecoder().decode(objects.get('Docs/unnamed/a_.txt')?.bytes)).toBe('one')
  })

  test('a taken path sends the file to its tagged path and leaves the other file as it was', async () => {
    const { backend, objects, store } = readable()
    await store.put('Docs/a.txt', new Blob(['theirs']))
    const first = await backend.put(new Blob(['mine']), { place: place('Docs/a.txt', 'f1') })
    expect(first.replica.locator).toBe('Docs/a (f1).txt')
    const second = await backend.put({ size: 6, stream: new Blob(['stream']).stream() }, { place: place('Docs/a.txt', 'f2') })
    expect(second.replica.locator).toBe('Docs/a (f2).txt')
    expect(new TextDecoder().decode(objects.get('Docs/a.txt')?.bytes)).toBe('theirs')
    const again = await backend.put(new Blob(['newer']), { place: place('Docs/a.txt', 'f1') })
    expect(again.replica.locator).toBe('Docs/a (f1).txt')
    expect(new TextDecoder().decode(objects.get('Docs/a (f1).txt')?.bytes)).toBe('newer')
  })

  test('removing a copy leaves the file alone that took its path since', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt', 'f1') })
    await store.put('a.txt', new Blob(['written by hand since']))
    await backend.remove(replica)
    expect(objects.has('a.txt')).toBe(true)
    await store.put('a.txt', new Blob(['mine']))
    await backend.remove(replica)
    await backend.remove(replica)
    expect(objects.has('a.txt')).toBe(false)
  })

  // Each device chooses a folder of its own for such a storage, and in this one the person works on the files too.
  test('in a folder on this device, only the very file goes, not another one as large', async () => {
    const { store, objects } = createMemoryStore()
    const backend = createExternalBackend({ id: 'ext1', kind: 'local', name: 'Folder', encrypted: false, mirror: false }, store)
    const sha256 = await hashFile(new Blob(['mine']))
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt', 'f1') })
    await store.put('a.txt', new Blob(['ours']))
    await expect(backend.remove(replica, sha256)).rejects.toMatchObject({ code: 'not-found' })
    expect(objects.has('a.txt')).toBe(true)
    await store.put('a.txt', new Blob(['mine']))
    await backend.remove(replica, sha256)
    expect(objects.has('a.txt')).toBe(false)
  })

  test('on other storage a copy is not read to be removed', async () => {
    const { backend, objects, state } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt', 'f1') })
    await backend.remove(replica, await hashFile(new Blob(['mine'])))
    expect([objects.size, state.served]).toEqual([0, 0])
  })

  test('moving a copy leaves the file alone that took its path since', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt', 'f1') })
    await store.put('a.txt', new Blob(['written by hand since']))
    await expect(backend.move!(replica, place('b.txt', 'f1'))).rejects.toMatchObject({ code: 'not-found' })
    expect([...objects.keys()]).toEqual(['a.txt'])
  })

  test('needs a place', async () => {
    const { backend } = readable()
    await expect(backend.put(new Blob(['x']))).rejects.toMatchObject({ code: 'invalid' })
  })

  test('opens ranges straight from the store and lists nothing', async () => {
    const { backend } = readable()
    const { replica } = await backend.put(new Blob(['0123456789']), { place: place('n.txt', 't') })
    const source = await backend.open(replica, 'unused')
    expect(source.size).toBe(10)
    expect(await text(source.read(3, 7))).toBe('3456')
    expect(await backend.list()).toEqual([])
  })

  test('inPlace holds at the plain and at the tagged path only', async () => {
    const { backend } = readable()
    const at = (locator: string) => ({ backendId: 'ext1', locator, encrypted: false, storedSize: 1 })
    const here = place('Docs/a.txt', 'f1')
    expect(backend.inPlace?.(at('Docs/a.txt'), here)).toBe(true)
    expect(backend.inPlace?.(at('Docs/a (f1).txt'), here)).toBe(true)
    expect(backend.inPlace?.(at('Docs/a (f2).txt'), here)).toBe(false)
    expect(backend.inPlace?.(at('Old/a.txt'), here)).toBe(false)
  })

  test('move copies to the new path, removes nothing, and a taken path takes the tagged one', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('Old/a.txt', 'f1') })
    expect(await backend.move!(replica, place('New/b.txt', 'f1'))).toEqual({ ...replica, locator: 'New/b.txt' })
    expect(objects.has('Old/a.txt')).toBe(true)
    await store.put('Other/c.txt', new Blob(['theirs']))
    expect(await backend.move!(replica, place('Other/c.txt', 'f1'))).toEqual({ ...replica, locator: 'Other/c (f1).txt' })
    expect(new TextDecoder().decode(objects.get('Other/c.txt')?.bytes)).toBe('theirs')
  })

  test('a move asked again after it was cut off ends at the same tagged path', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('Old/a.txt', 'f1') })
    await store.put('Other/c.txt', new Blob(['theirs']))
    await store.put('Other/c (f1).txt', new Blob(['half']))
    expect((await backend.move!(replica, place('Other/c.txt', 'f1'))).locator).toBe('Other/c (f1).txt')
    expect(new TextDecoder().decode(objects.get('Other/c (f1).txt')?.bytes)).toBe('mine')
  })
})

describe('paths', () => {
  test.for([
    ['a.txt', 'a.txt'],
    ['  spaced  /x', 'spaced/x'],
    ['a\\b/c', 'a/b/c'],
    ['//a///b//', 'a/b'],
    ['.', 'unnamed'],
    ['..', 'unnamed'],
    ['', 'unnamed'],
    ['nul\u0000in/del\u007f', 'nulin/del_'],
  ])('%s is stored as %s', ([path, expected]) => {
    expect(placePath(path!)).toBe(expected)
  })

  test.for([
    ['a.txt', 'a (t).txt'],
    ['Docs/archive.tar.gz', 'Docs/archive.tar (t).gz'],
    ['.hidden', '.hidden (t)'],
    ['trailing.', 'trailing. (t)'],
    ['noext', 'noext (t)'],
  ])('%s is tagged %s', ([path, expected]) => {
    expect(taggedPath(path!, 't')).toBe(expected)
  })

  test('a segment with only control characters reads as underscores, an empty one as unnamed', () => {
    expect(sanitizeSegment('\u0001\u0002')).toBe('__')
    expect(sanitizeSegment('\u0000')).toBe('unnamed')
  })
})
