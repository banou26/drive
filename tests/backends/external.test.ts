// Storage the person added holds either sealed objects, which must open only whole and unaltered, chunk by chunk, or
// readable files at their tree paths, which must never land on, or be counted as, someone else's file.
import type { RawStore } from '../../src/backends/raw'
import type { BackendEntry } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { readAll } from '../../src/crypto/bytes'
import { cipherSize, HEADER_SIZE, newKey, TAG_SIZE } from '../../src/crypto/dkc1'
import { hashFile } from '../../src/crypto/sha256'
import { createExternalBackend } from '../../src/backends/external'
import { placePath, sanitizeSegment, tagOf, taggedPath } from '../../src/backends/place'
import { folded } from '../../src/domain/name'
import { rawError } from '../../src/backends/raw'
import { moveByCopy } from '../../src/backends/raw/move'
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
  })

  test('seals a file of the person under a key of its own, but not another one that is there by now', async () => {
    const { backend, store } = sealed()
    await store.put('letter.txt', new Blob(['Dear Ada']))
    const letter = { backendId: backend.id, locator: 'letter.txt', encrypted: false, storedSize: 8 }
    const made = await backend.move!(letter, { path: 'Mine/letter.txt' })
    expect(made).toMatchObject({ encrypted: true, locator: expect.stringMatching(/^objects\//), storedSize: cipherSize(8, CHUNK) })
    expect(new TextDecoder().decode(await readAll((await backend.open(made, made.key!)).read(0, 8)))).toBe('Dear Ada')
    await expect(backend.move!({ ...letter, storedSize: 9 }, { path: 'Mine/letter.txt' })).rejects.toMatchObject({ code: 'not-found' })
    expect(await backend.list()).toHaveLength(1)
  })

  test('store rejections come out as platform codes', async () => {
    const { backend, state } = sealed()
    state.fail = 'blocked'
    await expect(backend.put(new Blob(['a']))).rejects.toMatchObject({ code: 'unavailable' })
    state.fail = 'denied'
    await expect(backend.list()).rejects.toMatchObject({ code: 'denied' })
    state.fail = 'too-large'
    await expect(backend.put(new Blob(['a']))).rejects.toMatchObject({ code: 'too-large', message: expect.stringContaining('256 MiB') })
  })
})

describe('a readable backend', () => {
  const place = (path: string) => ({ path })

  test('stores the file at its tree path, made safe', async () => {
    const { backend, objects } = readable()
    const { replica } = await backend.put(new Blob(['one']), { place: place('Docs/../a\u0001.txt') })
    expect(replica).toMatchObject({ backendId: 'ext1', locator: 'Docs/unnamed/a_.txt', encrypted: false, storedSize: 3 })
    expect(new TextDecoder().decode(objects.get('Docs/unnamed/a_.txt')?.bytes)).toBe('one')
  })

  // Only its path and size tell a copy, so the removal of one must never find another at its name.
  test('a taken path gives every copy a name of its own beside it and leaves the other file as it was', async () => {
    const { backend, objects, store } = readable()
    await store.put('Docs/a.txt', new Blob(['theirs']))
    const { replica: first } = await backend.put(new Blob(['mine']), { place: place('Docs/a.txt') })
    const { replica: second } = await backend.put({ size: 4, stream: new Blob(['mine']).stream() }, { place: place('Docs/a.txt') })
    const third = await backend.move!(first, place('Docs/a.txt'))
    for (const { locator } of [first, second, third]) expect(locator).toMatch(/^Docs\/a \([0-9a-f]{8}\)\.txt$/)
    expect(objects.size).toBe(4)
    expect(new TextDecoder().decode(objects.get('Docs/a.txt')?.bytes)).toBe('theirs')
  })

  /** Storage that looks whether a name is free before it writes, but not again once all of the file has come, as most does. */
  const hasty = () => {
    const { store, objects } = createMemoryStore()
    const free = async (path: string, createOnly = false) => {
      if (createOnly && objects.has(path)) throw rawError('exists', `${path} exists`)
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    const put: RawStore['put'] = (path, data, options) => free(path, options?.createOnly).then(() => store.put(path, data))
    const copy: RawStore['copy'] = (from, to, options) => free(to, options?.createOnly).then(() => store.copy(from, to))
    return { store, objects, backend: createExternalBackend(entry(false), { ...store, put, copy }) }
  }

  test('files of one name that are stored at once get a name each, though the storage takes the last one for all', async () => {
    const { backend, objects } = hasty()
    const { replica } = await backend.put(new Blob(['three']), { place: place('Old/cover.jpg') })
    const stored = await Promise.all([
      backend.put(new Blob(['one']), { place: place('Photos/cover.jpg') }),
      backend.put({ size: 3, stream: new Blob(['two']).stream() }, { place: place('Photos/Cover.JPG') }),
      backend.move!(replica, place('Photos/cover.jpg')).then(moved => ({ replica: moved })),
    ])
    expect(stored.map(each => new TextDecoder().decode(objects.get(each.replica.locator)?.bytes))).toEqual(['one', 'two', 'three'])
    expect(stored[0]?.replica.locator).toBe('Photos/cover.jpg')
    expect(new Set(stored.map(each => each.replica.locator.toLowerCase())).size).toBe(3)
  })

  test('a name is free again when the file that was to get it could not be stored', async () => {
    const { backend, store } = hasty()
    const broken = { size: 3, stream: new ReadableStream<Uint8Array>({ pull: controller => controller.error(new Error('gone')) }) }
    await expect(backend.put(broken, { place: place('a.txt') })).rejects.toThrow()
    expect(await store.size('a.txt')).toBe(null)
    expect((await backend.put(new Blob(['one']), { place: place('a.txt') })).replica.locator).toBe('a.txt')
  })

  test('a copy that is stored beside a taken name with a given tag goes over the one a failed try left there', async () => {
    const { backend, objects, store } = readable()
    await store.put('a.txt', new Blob(['theirs']))
    const tag = tagOf('content')
    for (const text of ['cut', 'mine']) {
      expect((await backend.put(new Blob([text]), { place: { path: 'a.txt', tag } })).replica.locator).toBe(`a (${tag}).txt`)
    }
    expect([...objects].map(([path, { bytes }]) => [path, new TextDecoder().decode(bytes)])).toEqual([['a.txt', 'theirs'], [`a (${tag}).txt`, 'mine']])
  })

  test('removing a copy leaves the file alone that took its path since', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt') })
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
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt') })
    await store.put('a.txt', new Blob(['ours']))
    await expect(backend.remove(replica, sha256)).rejects.toMatchObject({ code: 'not-found' })
    expect(objects.has('a.txt')).toBe(true)
    await store.put('a.txt', new Blob(['mine']))
    await backend.remove(replica, sha256)
    expect(objects.has('a.txt')).toBe(false)
  })

  test.for([['readable', false], ['encrypted', true]] as const)('in a folder on this device that is another one than the copy was made in, %s or not, nothing opens as that copy', async ([, encrypted]) => {
    const { store } = createMemoryStore()
    const backend = createExternalBackend({ id: 'ext1', kind: 'local', name: 'Folder', encrypted, mirror: false }, store)
    const copy = { backendId: 'ext1', locator: 'notes.txt', encrypted: false, storedSize: 9 }
    await expect(backend.open(copy, '')).rejects.toMatchObject({ code: 'not-found' })
    await store.put('notes.txt', new Blob(['milk, eggs and bread']))
    await expect(backend.open(copy, '')).rejects.toMatchObject({ code: 'not-found' })
    await store.put('notes.txt', new Blob(['my thesis']))
    expect(await text((await backend.open(copy, '')).read(3, 9))).toBe('thesis')
  })

  test('on other storage a copy is not read to be removed', async () => {
    const { backend, objects, state } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt') })
    await backend.remove(replica, await hashFile(new Blob(['mine'])))
    expect([objects.size, state.served]).toEqual([0, 0])
  })

  test('moving a copy leaves the file alone that took its path since', async () => {
    const { backend, objects, store } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('a.txt') })
    await store.put('a.txt', new Blob(['written by hand since']))
    await expect(backend.move!(replica, place('b.txt'))).rejects.toMatchObject({ code: 'not-found' })
    expect([...objects.keys()]).toEqual(['a.txt'])
  })

  test('needs a place', async () => {
    const { backend } = readable()
    await expect(backend.put(new Blob(['x']))).rejects.toMatchObject({ code: 'invalid' })
  })

  test('opens ranges straight from the store and lists nothing', async () => {
    const { backend } = readable()
    const { replica } = await backend.put(new Blob(['0123456789']), { place: place('n.txt') })
    const source = await backend.open(replica, 'unused')
    expect(source.size).toBe(10)
    expect(await text(source.read(3, 7))).toBe('3456')
    expect(await backend.list()).toEqual([])
  })

  // Storage that ignores case takes a move to the same name in another case for a move onto the file itself.
  test.for([
    ['Docs/a.txt', 'Docs/a.txt', true],
    ['Docs/a (0123abcd).txt', 'Docs/a.txt', true],
    ['docs/A.TXT', 'Docs/a.txt', true],
    ['docs/A (0123abcd).TXT', 'Docs/a.txt', true],
    ['Docs/Cafe\u0301.txt', 'Docs/Caf\u00e9.txt', true],
    ['Docs/a (0123abcd).txt', 'Docs/a (0123abcd).txt', true],
    ['Docs/noext (0123abcd)', 'Docs/noext', true],
    ['/Mine/anywhere.txt', 'Docs/a.txt', true],
    ['Docs/Invoice (20231105).pdf', 'Docs/Invoice.pdf', false],
    ['Docs/a (2).txt', 'Docs/a.txt', false],
    ['Docs/a (0123abcd).b.txt', 'Docs/a.b.txt', false],
    ['Docs/a (0123abcd)/b.txt', 'Docs/a/b.txt', false],
    ['Old/a.txt', 'Docs/a.txt', false],
  ] as const)('a copy at %s belongs to %s: %s', ([locator, path, belongs]) => {
    expect(readable().backend.inPlace?.({ backendId: 'ext1', locator, encrypted: false, storedSize: 1 }, place(path))).toBe(belongs)
  })

  test('move copies to the new path and removes nothing', async () => {
    const { backend, objects } = readable()
    const { replica } = await backend.put(new Blob(['mine']), { place: place('Old/a.txt') })
    expect(await backend.move!(replica, place('New/b.txt'))).toEqual({ ...replica, locator: 'New/b.txt' })
    expect([...objects.keys()].sort()).toEqual(['New/b.txt', 'Old/a.txt'])
  })
})

describe('the files it only lists', () => {
  /** Storage that takes `A` and `a` for one name, like the disks of macOS and Windows. */
  const caseless = () => {
    const { store, objects } = createMemoryStore()
    const at = (path: string) => [...objects.keys()].find(each => folded(each) === folded(path)) ?? path
    const own = {
      ...store,
      size: (path: string) => store.size(at(path)),
      remove: (path: string) => store.remove(at(path)),
      copy: (from: string, to: string, options?: { createOnly?: boolean }) => store.copy(at(from), at(to), options),
    }
    return { store, objects, backend: createExternalBackend(entry(false), { ...own, move: moveByCopy(own) }) }
  }

  test('a file gets a name that differs in case alone, also where that is the same name', async () => {
    const { backend, objects, store } = caseless()
    await store.put('Docs/a.txt', new Blob(['mine']))
    await backend.crawl!.move('Docs/a.txt', 'Docs/A.TXT', 4)
    expect([...objects].map(([path, { bytes }]) => [path, new TextDecoder().decode(bytes)])).toEqual([['Docs/A.TXT', 'mine']])
    await store.put('Docs/b.txt', new Blob(['theirs']))
    await expect(backend.crawl!.move('Docs/A.TXT', 'Docs/B.txt', 4)).rejects.toMatchObject({ code: 'invalid' })
    await expect(backend.crawl!.copy('Docs/A.TXT', 'Docs/B.txt')).rejects.toMatchObject({ code: 'invalid' })
    expect([...objects.keys()]).toEqual(['Docs/A.TXT', 'Docs/b.txt'])
  })

  test('a move is asked for again when its answer was lost, and is made once', async () => {
    const { backend, objects, store } = readable()
    await store.put('a.txt', new Blob(['mine']))
    for (let time = 0; time < 2; time++) await backend.crawl!.move('a.txt', 'Docs/b.txt', 4)
    await expect(backend.crawl!.move('a.txt', 'Docs/b.txt', 5)).rejects.toMatchObject({ code: 'not-found' })
    expect([...objects.keys()]).toEqual(['Docs/b.txt'])
  })

  test('one that changed since it was listed is not removed', async () => {
    const { backend, objects, store } = readable()
    await store.put('a.txt', new Blob(['much longer']))
    await expect(backend.crawl!.remove('a.txt', 4)).rejects.toMatchObject({ code: 'not-found' })
    await backend.crawl!.remove('a.txt', 11)
    expect(objects.size).toBe(0)
    await expect(backend.crawl!.remove('a.txt', 11)).rejects.toMatchObject({ code: 'not-found' })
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

  // A name with a date in it is a person's own, not a copy that got a tag.
  test('every content has a tag of its own, always the same, and never one that reads like a date', () => {
    const tags = Array.from({ length: 200 }, (_, index) => tagOf(`c${index}`))
    expect(new Set(tags).size).toBe(200)
    for (const tag of tags) expect(tag).toMatch(/^[a-f][0-9a-f]{7}$/)
    expect(tagOf('c0')).toBe(tags[0])
  })

  test('a segment with only control characters reads as underscores, an empty one as unnamed', () => {
    expect(sanitizeSegment('\u0001\u0002')).toBe('__')
    expect(sanitizeSegment('\u0000')).toBe('unnamed')
  })
})
