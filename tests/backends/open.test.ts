// A copy is made of the bytes that another copy holds, and a person can change that one from outside. Bytes that are not
// the file's own must never end up as a copy of it, since the last good copy may be removed for that one.
import type { Backend } from '../../src/backends/port'
import type { Content } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { readWhole } from '../../src/backends/open'
import { hashFile } from '../../src/crypto/sha256'
import { createMemoryStore } from '../fake/raw'

const TEXT = 'thesis '.repeat(30_000)

/** The chunks that come before the end or the failure of a copy of `TEXT` that now holds `there`. */
const read = async (there: string, encrypted = false, known = true) => {
  const memory = createMemoryStore()
  const backend: Backend = createExternalBackend(
    { id: 'nas', kind: 'webdav', name: 'Nas', url: 'https://dav.example.test/', auth: null, encrypted, mirror: false }, memory.store)
  const { replica, key } = await backend.put(new Blob([TEXT]), { place: { path: 'thesis.txt' } })
  if (!encrypted) await memory.store.put('thesis.txt', new Blob([there]))
  const content: Content = { id: 'c1', size: TEXT.length, mime: 'text/plain', key, replicas: [replica], ...(known ? { sha256: await hashFile(new Blob([TEXT])) } : {}) }
  const { size, stream } = await readWhole(new Map([['nas', backend]]), content)
  let length = 0
  const failure = await stream.pipeTo(new WritableStream({ write: chunk => { length += chunk.length } })).then(() => null, (error: { code?: string }) => error.code)
  return { size, length, failure }
}

test.for([['readable', false], ['encrypted', true]] as const)('a %s copy is read to its end', async ([, encrypted]) => {
  expect(await read(TEXT, encrypted)).toEqual({ size: TEXT.length, length: TEXT.length, failure: null })
})

test.for([
  ['is another one as large', TEXT.replace(/^t/, 'T'), true],
  ['is shorter now', TEXT.slice(0, -1), true],
  ['is shorter now, and whose hash is not known', TEXT.slice(0, -1), false],
] as const)('that of a file that %s fails before its last byte', async ([, there, known]) => {
  const { length, failure } = await read(there, false, known)
  expect(failure).toBe('not-found')
  expect(length).toBeLessThan(TEXT.length)
})

test('that of a file whose hash is not known is read as it is', async () => {
  expect(await read(TEXT.replace(/^t/, 'T'), false, false)).toMatchObject({ length: TEXT.length, failure: null })
})
