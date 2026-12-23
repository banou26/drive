// Moves on storage that has none of its own, and names that differ in case alone.
import type { BackendEntry } from '../../src/domain/types'

import { afterEach, expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { moveByCopy } from '../../src/backends/raw/move'
import { createS3Store } from '../../src/backends/raw/s3'
import { createMemoryStore } from '../fake/raw'

const { fetch } = globalThis

afterEach(() => {
  globalThis.fetch = fetch
})

const BUCKET = {
  id: 'box', kind: 's3', name: 'Box', endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's', prefix: '', pathStyle: true, encrypted: false, mirror: false,
} satisfies BackendEntry

const textsOf = ({ objects }: ReturnType<typeof createMemoryStore>) =>
  Object.fromEntries([...objects].map(([path, { bytes }]) => [path, new TextDecoder().decode(bytes)]))

test('what another app saves while a file is copied to its new place is not removed with the old one', async () => {
  const memory = createMemoryStore()
  const { store } = memory
  await store.put('thesis.txt', new Blob(['draft']))
  // A copy of a large file takes minutes.
  const move = moveByCopy({ ...store, copy: async (from, to, options) => {
    await store.copy(from, to, options)
    await store.put('thesis.txt', new Blob(['the final version']))
  } })
  await move('thesis.txt', 'done/thesis.txt', 5).catch(() => {})
  expect(Object.values(textsOf(memory))).toContain('the final version')
})

test.for([['file', false], ['folder', true]] as const)('a %s keeps its name when one that differs in case alone is taken by another', async ([, isFolder]) => {
  const memory = createMemoryStore()
  const { store, objects } = memory
  const moveFolder = async (from: string, to: string) => {
    const inside = (folder: string) => [...objects.keys()].filter(path => path.startsWith(`${folder}/`))
    if (inside(to).length > 0) throw Object.assign(new Error('taken'), { code: 'exists' })
    for (const path of inside(from)) await store.move(path, `${to}${path.slice(from.length)}`, objects.get(path)!.bytes.length)
  }
  const backend = createExternalBackend(BUCKET, { ...store, moveFolder })
  await store.put('notes/a.txt', new Blob(['mine']))
  await store.put('Notes/a.txt', new Blob(['theirs']))
  const before = textsOf(memory)
  const moving = isFolder ? backend.crawl!.moveFolder!('notes', 'Notes') : backend.crawl!.move('notes/a.txt', 'Notes/a.txt', 4)
  await expect(moving).rejects.toMatchObject({ code: 'invalid' })
  expect(textsOf(memory)).toEqual(before)
})

test('of two files that move to one name at once none is lost on S3 that takes no condition on a copy', async () => {
  const objects = new Map([['march/invoice.pdf', 'of march'], ['april/invoice.pdf', 'of april, longer']])
  // MinIO answers a CopyObject with If-None-Match like one without.
  globalThis.fetch = (async (url: string, { method = 'GET', headers }: RequestInit = {}) => {
    const key = new URL(url).pathname.slice('/b/'.length)
    const from = new Headers(headers).get('x-amz-copy-source')?.slice('/b/'.length)
    if (method === 'PUT' && from) objects.set(key, objects.get(from)!)
    if (method === 'DELETE') objects.delete(key)
    const found = objects.get(key)
    return new Response(method === 'HEAD' || method === 'DELETE' ? null : '<CopyObjectResult/>', {
      status: method === 'HEAD' && found === undefined ? 404 : 200, headers: { 'content-length': String(found?.length ?? 0) },
    })
  }) as typeof globalThis.fetch
  const { crawl } = createExternalBackend(BUCKET, createS3Store(BUCKET))
  await Promise.allSettled([...objects].map(([path, { length }]) => crawl!.move(path, 'taxes/invoice.pdf', length)))
  expect([...objects.values()].sort()).toEqual(['of april, longer', 'of march'])
})

test('nothing goes to a name that Drive is writing to in its folder at a service, but to the same one elsewhere', async () => {
  const { store, objects } = createMemoryStore()
  let arrive = () => {}
  const arrived = new Promise<void>(resolve => {
    arrive = resolve
  })
  const entry = { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted: false, mirror: false } satisfies BackendEntry
  const { put, crawl } = createExternalBackend(entry, { ...store, put: (...args) => arrived.then(() => store.put(...args)) })
  await store.put('/a.txt', new Blob(['mine']))
  const writing = put(new Blob(['of Drive']), { place: { path: 'x.txt' } })
  await expect(crawl!.move('a.txt', 'FKN Drive/X.txt', 4)).rejects.toMatchObject({ code: 'invalid' })
  await expect(crawl!.copy('a.txt', 'FKN Drive/x.txt')).rejects.toMatchObject({ code: 'invalid' })
  await crawl!.copy('a.txt', 'x.txt')
  arrive()
  await writing
  await crawl!.move('x.txt', 'y.txt', 4)
  expect([...objects.keys()].sort()).toEqual(['/a.txt', '/y.txt', 'x.txt'])
})
