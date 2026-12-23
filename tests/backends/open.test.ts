// A copy is made of the bytes that another copy holds, and a person can change that one from outside. Bytes that are not
// the file's own must never end up as a copy of it, since the last good copy may be removed for that one.
import type { Backend } from '../../src/backends/port'
import type { Content } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { openContent, readWhole } from '../../src/backends/open'
import { hashFile } from '../../src/crypto/sha256'
import { createMemoryStore } from '../fake/raw'

const TEXT = 'thesis '.repeat(30_000)

/** How much comes before the end or the failure of a copy of `TEXT` that holds `there`, since before it was looked at or only then. */
const read = async (there: string, { encrypted = false, known = true, late = false } = {}) => {
  const memory = createMemoryStore()
  const backend: Backend = createExternalBackend(
    { id: 'nas', kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/', auth: null, encrypted, mirror: false }, memory.store)
  const { replica, key } = await backend.put(new Blob([TEXT]), { place: { path: 'thesis.txt' } })
  if (!encrypted) await memory.store.put('thesis.txt', new Blob([there]))
  const content: Content = { id: 'c1', size: TEXT.length, mime: 'text/plain', key, replicas: [replica], ...(known ? { sha256: await hashFile(new Blob([TEXT])) } : {}) }
  const backends = new Map([['nas', late ? { ...backend, isThere: () => Promise.resolve(true) } : backend]])
  let length = 0
  const copied = readWhole(backends, content).then(({ whole }) => whole().pipeTo(new WritableStream({ write: chunk => { length += chunk.length } })))
  const failure = await copied.then(() => null, (error: { code?: string }) => error.code)
  return { length, failure }
}

test.for([['readable', false], ['encrypted', true]] as const)('a %s copy is read to its end', async ([, encrypted]) => {
  expect(await read(TEXT, { encrypted })).toEqual({ length: TEXT.length, failure: null })
})

test.for([
  ['is another one as large', TEXT.replace(/^t/, 'T'), { known: true }],
  ['gets shorter meanwhile', TEXT.slice(0, -1), { known: true, late: true }],
  ['gets shorter meanwhile, and whose hash is not known', TEXT.slice(0, -1), { known: false, late: true }],
] as const)('that of a file that %s fails before its last byte', async ([, there, how]) => {
  const { length, failure } = await read(there, how)
  expect(failure).toBe('not-found')
  expect(length).toBeGreaterThan(0)
  expect(length).toBeLessThan(TEXT.length)
})

test('nothing is read of one that has another size', async () => {
  for (const there of [TEXT.slice(0, -1), `${TEXT}.`]) expect(await read(there, { known: false })).toEqual({ length: 0, failure: 'not-found' })
})

test('a person who opens a file waits for no such look', async () => {
  const memory = createMemoryStore()
  const backend = createExternalBackend(
    { id: 'nas', kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/', auth: null, encrypted: false, mirror: false }, memory.store)
  const { replica, key } = await backend.put(new Blob([TEXT]), { place: { path: 'thesis.txt' } })
  const isThere = () => Promise.reject(new Error('looked'))
  const source = await openContent(new Map([['nas', { ...backend, isThere }]]), { id: 'c1', size: TEXT.length, mime: 'text/plain', key, replicas: [replica] })
  expect(await new Response(source.read(0, 6)).text()).toBe('thesis')
})

test('that of a file whose hash is not known is read as it is', async () => {
  expect(await read(TEXT.replace(/^t/, 'T'), { known: false })).toEqual({ length: TEXT.length, failure: null })
})
