// A zip is written in one pass with sizes after the data, so every archive here is read back by a real unzipper too.
import type { Draft } from '../../src/domain/ops'
import type { Node } from '../../src/domain/types'
import type { DownloadSource } from '../../src/transfer/streams'
import type { ZipEntry } from '../../src/transfer/zip'

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vite-plus/test'

import { createFknBackend } from '../../src/backends/fkn'
import { FKN_BACKEND } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'
import { downloadFile, downloadSelection, zipPlan } from '../../src/transfer/download'
import { zipStream } from '../../src/transfer/zip'
import { world } from '../library/helpers'

const u16 = (buf: Uint8Array, at: number) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint16(at, true)
const u32 = (buf: Uint8Array, at: number) => new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(at, true)

const parse = (zip: Uint8Array): Map<string, Uint8Array> => {
  const files = new Map<string, Uint8Array>()
  let end = -1
  for (let at = zip.length - 22; at >= 0 && end < 0; at--) if (u32(zip, at) === 0x06054B50) end = at
  expect(end).toBeGreaterThan(-1)
  let at = u32(zip, end + 16)
  for (let index = 0; index < u16(zip, end + 10); index++) {
    expect(u32(zip, at)).toBe(0x02014B50)
    const size = u32(zip, at + 20)
    const nameLength = u16(zip, at + 28)
    const local = u32(zip, at + 42)
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength))
    expect(u32(zip, local)).toBe(0x04034B50)
    const data = local + 30 + u16(zip, local + 26) + u16(zip, local + 28)
    files.set(name, zip.subarray(data, data + size))
    at += 46 + nameLength + u16(zip, at + 30) + u16(zip, at + 32)
  }
  return files
}

const CHECK = 'import sys, zipfile, json\nz = zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({"bad": z.testzip(), "names": z.namelist()}))'

/** Python's zipfile reads every member and checks its CRC. A missing python3 fails the test. */
const unzipper = (zip: Uint8Array): { bad: string | null, names: string[] } => {
  const dir = mkdtempSync(join(tmpdir(), 'drive-zip-'))
  try {
    writeFileSync(join(dir, 'a.zip'), zip)
    return JSON.parse(execFileSync('python3', ['-I', '-c', CHECK, join(dir, 'a.zip')], { encoding: 'utf8' })) as { bad: string | null, names: string[] }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer())

const entry = (path: string, bytes: Uint8Array): ZipEntry => ({
  path,
  modifiedAt: Date.UTC(2024, 4, 6, 12),
  open: async () => ({ size: bytes.length, read: (start, end) => new Blob([bytes.slice(start, end)]).stream() }),
})

describe('zipStream', () => {
  test('writes a valid archive with UTF-8 paths and an empty file', async () => {
    const a = new TextEncoder().encode('hello drive')
    const c = Uint8Array.from({ length: 200_000 }, (_, index) => index % 251)
    const zip = await bytesOf(zipStream([
      entry('docs/hello.txt', a),
      entry('docs/empty.bin', new Uint8Array(0)),
      entry('日本語/data.bin', c),
    ], new AbortController().signal))
    const parsed = parse(zip)
    expect([...parsed.keys()]).toEqual(['docs/hello.txt', 'docs/empty.bin', '日本語/data.bin'])
    expect(parsed.get('docs/hello.txt')).toEqual(a)
    expect(parsed.get('docs/empty.bin')?.length).toBe(0)
    expect(Buffer.compare(parsed.get('日本語/data.bin')!, c)).toBe(0)
    expect(unzipper(zip)).toEqual({ bad: null, names: ['docs/hello.txt', 'docs/empty.bin', '日本語/data.bin'] })
  })

  test('the unzipper catches a broken CRC', async () => {
    const zip = await bytesOf(zipStream([entry('a.txt', new TextEncoder().encode('abc'))], new AbortController().signal))
    zip[30 + 5] = 'x'.charCodeAt(0)
    expect(unzipper(zip).bad).toBe('a.txt')
  })

  test('an entry opens only when the archive reaches it', async () => {
    const opened: string[] = []
    const lazy = (path: string): ZipEntry => ({ ...entry(path, new Uint8Array(4)), open: async () => {
      opened.push(path)
      return entry(path, new Uint8Array(4)).open()
    } })
    const reader = zipStream([lazy('a'), lazy('b')], new AbortController().signal).getReader()
    await reader.read()
    expect(opened).toEqual(['a'])
    await reader.cancel()
  })

  test('a short source fails the archive', async () => {
    const short: ZipEntry = { ...entry('a', new Uint8Array(4)), open: async () => ({ size: 8, read: () => new Blob([new Uint8Array(4)]).stream() }) }
    await expect(bytesOf(zipStream([short], new AbortController().signal))).rejects.toThrow('short read')
  })

  test('an aborted signal fails the archive', async () => {
    const abort = new AbortController()
    abort.abort(new Error('stop'))
    await expect(bytesOf(zipStream([entry('a', new Uint8Array(1))], abort.signal))).rejects.toThrow('stop')
  })
})

const drafts = {
  folder: (id: string, name: string, parent: string | null): Draft[] => [
    { e: 'folder', id, g: 'born', v: 1 },
    { e: 'folder', id, g: 'name', v: name },
    { e: 'folder', id, g: 'parent', v: parent },
  ],
}

const library = async () => {
  const { device, open } = world()
  const platform = device()
  const lib = open(platform.files)
  await lib.sync()
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const backend = backends.get(FKN_BACKEND)!
  const file = async (id: string, name: string, parent: string | null, text: string, trashed = false): Promise<Draft[]> => {
    const stored = await backend.put(new Blob([text]))
    const { backendId, ...replica } = stored.replica
    return [
      { e: 'content', id: `c-${id}`, g: 'blob', v: { size: text.length, mime: 'text/plain', key: stored.key } },
      { e: 'content', id: `c-${id}`, g: 'replica', k: backendId, v: replica },
      { e: 'file', id, g: 'born', v: 1 },
      { e: 'file', id, g: 'name', v: name },
      { e: 'file', id, g: 'parent', v: parent },
      { e: 'file', id, g: 'body', v: { contentId: `c-${id}`, modifiedAt: Date.UTC(2024, 0, 2) } },
      ...(trashed ? [{ e: 'file', id, g: 'trash', v: 5 } as Draft] : []),
    ]
  }
  await lib.commit([
    ...drafts.folder('photos', 'Photos', null),
    ...drafts.folder('sub', 'Sub', 'photos'),
    ...await file('f1', 'a.txt', 'photos', 'one'),
    ...await file('f2', 'a.txt', 'photos', 'two'),
    ...await file('f3', 'A.TXT', 'photos', 'three'),
    ...await file('f4', 'gone.txt', 'photos', 'gone', true),
    ...await file('f5', 'b.txt', 'sub', 'bee'),
    ...await file('f6', 'top.txt', null, 'top'),
  ])
  const saved: Array<{ name: string, source: DownloadSource }> = []
  const save = async (name: string, source: DownloadSource) => {
    saved.push({ name, source })
  }
  return { parts: { library: lib, backends: () => backends, save }, saved }
}

describe('downloading a selection', () => {
  test('a folder zips with its own name, duplicate names numbered and trashed children left out', async () => {
    const { parts, saved } = await library()
    await downloadSelection(parts, ['photos'])
    expect(saved.map(item => [item.name, item.source.size])).toEqual([['Photos.zip', null]])
    const zip = await bytesOf(saved[0]!.source.read(new AbortController().signal))
    const files = Object.fromEntries([...parse(zip)].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]))
    expect(files).toEqual({
      'Photos/a.txt': 'one',
      'Photos/a (2).txt': 'two',
      'Photos/A (3).TXT': 'three',
      'Photos/Sub/b.txt': 'bee',
    })
    expect(unzipper(zip).bad).toBe(null)
  })

  test('several nodes zip as Drive.zip, and a node inside another selected one is not repeated', async () => {
    const { parts, saved } = await library()
    await downloadSelection(parts, ['sub', 'f6', 'f5'])
    expect(saved[0]?.name).toBe('Drive.zip')
    const zip = await bytesOf(saved[0]!.source.read(new AbortController().signal))
    expect([...parse(zip).keys()].sort()).toEqual(['Sub/b.txt', 'top.txt'])
  })

  test('one file downloads as itself', async () => {
    const { parts, saved } = await library()
    await downloadSelection(parts, ['f6'])
    await downloadFile(parts, 'f1')
    expect(saved.map(item => [item.name, item.source.size])).toEqual([['top.txt', 3], ['a.txt', 3]])
    expect(new TextDecoder().decode(await bytesOf(saved[0]!.source.read(new AbortController().signal)))).toBe('top')
  })

  test('names that cannot be path segments are made safe', () => {
    const base = { createdAt: 1, starred: false, trashedAt: null, sharedAt: null }
    const content = { id: 'c', size: 0, mime: 'text/plain', key: 'k', replicas: [] }
    const view = {
      ...emptyView(),
      rev: 1,
      contents: new Map([['c', content]]),
      nodes: new Map<string, Node>([
        ['d', { ...base, id: 'd', parentId: null, name: '..' }],
        ['f', { ...base, id: 'f', parentId: 'd', name: 'a/b\\c\u0001', contentId: 'c', modifiedAt: 0 }],
      ]),
    }
    expect(zipPlan(view, ['d'])).toEqual({ name: '_.zip', entries: [{ path: '_/a_b_c_', modifiedAt: 0, content }] })
  })

  test('nothing to download rejects not-found', async () => {
    const { parts } = await library()
    await expect(downloadSelection(parts, ['nope'])).rejects.toMatchObject({ code: 'not-found' })
    await expect(downloadFile(parts, 'photos')).rejects.toMatchObject({ code: 'not-found' })
  })
})
