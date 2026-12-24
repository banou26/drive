// A stream that is too long for the memory goes to a WebDAV server through a file on the disk, and none of them stays there.
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { clearSpool } from '../../src/backends/raw/spool'
import { createWebDavStore } from '../../src/backends/raw/webdav'
import { open } from '../fake/directory'
import { createDisk } from '../fake/disk'
import { firstDifference, patterned } from '../pattern'

const MIB = 1_048_576
const SIZE = 33 * MIB

const store = createWebDavStore({ kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/files/', auth: null })

const streamOf = (size: number, stated = size) => {
  let at = 0
  const stream = new ReadableStream<Uint8Array>({
    pull: controller => {
      const piece = patterned(Math.min(MIB, size - at), 0, at)
      at += piece.length
      if (piece.length > 0) controller.enqueue(piece)
      else controller.close()
    },
  }, { highWaterMark: 0 })
  return { size: stated, stream }
}

let disk = createDisk()
/** What the server was sent, its first byte that is wrong, and how many files were on the disk by then. */
let puts: Array<{ from: 'disk' | 'memory', size: number, wrongAt: number, onDisk: number }> = []

const install = (storage: object, status = 201) => {
  disk = createDisk()
  puts = []
  vi.stubGlobal('navigator', { locks: navigator.locks, storage: { getDirectory: async () => open(disk), ...storage } })
  vi.stubGlobal('fetch', async (_: string, { method, body }: RequestInit) => {
    if (method !== 'PUT') return new Response(null, { status: 201 })
    const bytes = await new Response(body).bytes()
    puts.push({ from: body instanceof File ? 'disk' : 'memory', size: bytes.length, wrongAt: firstDifference(bytes), onDisk: disk.files.size })
    return new Response(null, { status })
  })
}

beforeEach(() => {
  install({})
  return () => vi.unstubAllGlobals()
})

describe('a stream put on a WebDAV server', () => {
  test('goes through the disk when it is long, and leaves nothing there', async () => {
    await store.put('objects/film', streamOf(SIZE))
    expect(puts).toEqual([{ from: 'disk', size: SIZE, wrongAt: -1, onDisk: 1 }])
    expect(disk.files.size).toBe(0)
  })

  test('goes through the memory when it is short', async () => {
    await store.put('objects/photo', streamOf(MIB))
    expect(puts).toEqual([{ from: 'memory', size: MIB, wrongAt: -1, onDisk: 0 }])
  })

  test.for([
    ['a page may write no files', { getDirectory: () => Promise.reject(new DOMException('No.', 'SecurityError')) }],
    ['the browser has none for a page', { getDirectory: undefined }],
  ] as const)('goes through the memory where %s, up to 256 MiB', async ([, storage]) => {
    install(storage)
    await store.put('objects/film', streamOf(SIZE))
    expect(puts).toEqual([{ from: 'memory', size: SIZE, wrongAt: -1, onDisk: 0 }])
    const long = streamOf(257 * MIB)
    await expect(store.put('objects/long', long)).rejects.toMatchObject({ code: 'too-large' })
    expect([puts.length, long.stream.locked]).toEqual([1, false])
  })

  test('leaves nothing on the disk when the server refuses it, when it ends early or when it is stopped', async () => {
    install({}, 507)
    await expect(store.put('objects/film', streamOf(SIZE))).rejects.toMatchObject({ code: 'unavailable' })
    expect([puts.length, disk.files.size]).toEqual([1, 0])
    await expect(store.put('objects/film', streamOf(SIZE, SIZE + 1))).rejects.toMatchObject({ code: 'unavailable' })
    const stopped = new DOMException('Stopped.', 'AbortError')
    await expect(store.put('objects/film', streamOf(SIZE), { signal: AbortSignal.abort(stopped) })).rejects.toBe(stopped)
    expect([puts.length, disk.files.size]).toEqual([1, 0])
  })
})

test('what a closed tab has left on the disk is removed at the next start, unless a tab is sending', async () => {
  const leave = () => disk.write('drive-spool/left', 'half a film')
  leave()
  await clearSpool()
  expect([...disk.files.keys()]).toEqual([])
  let during: string[] = []
  vi.stubGlobal('fetch', async (_: string, { method }: RequestInit) => {
    if (method === 'PUT') {
      leave()
      await clearSpool()
      during = [...disk.files.keys()]
    }
    return new Response(null, { status: 201 })
  })
  await store.put('objects/film', streamOf(SIZE))
  expect(during).toHaveLength(2)
  await clearSpool()
  expect([...disk.files.keys()]).toEqual([])
})
