// Drive's reader fetches a file from another host with the person's cookies, and for some files nothing says beforehand how
// large they are. A file cut short, a page of words or a part of a file must never pass for the file, and a host that is
// only busy must read as that, since the import then waits instead of giving the file up.
import type { MockRequest, MockResponse } from '../../fake/google-service'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { createBridge } from '../../../src/backends/site/bridge'
import { readerAgent } from '../../../src/backends/site/reader'
import { readAll } from '../../../src/crypto/bytes'
import { createFakeFrames } from '../../fake/frames'
import { mount } from './rig'

const ORIGIN = 'https://files.example.test'
const FILE = { 'content-type': 'application/octet-stream' }

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/** Reads `start` to `end` of an address that gives `answer`, and what it was asked. */
const read = async (answer: Partial<MockResponse>, start = 0, end = Infinity) => {
  const asked: MockRequest[] = []
  const fake = createFakeFrames({ network: async request => {
    asked.push(request)
    return { status: 200, headers: FILE, cookies: [], body: null, ...answer }
  } })
  const page = await fake.frames.attach({ iframe: mount(), domains: [], jar: 'persistent', blank: `${ORIGIN}/` })
  const bridge = createBridge({ page, provider: { origin: ORIGIN, agent: readerAgent }, folder: '' })
  closers.push(() => {
    bridge.close()
    fake.closeAll()
  })
  return { asked, bytes: readAll(bridge.read(`${ORIGIN}/file`, start, end)).then(bytes => new TextDecoder().decode(bytes)) }
}

describe('a file of unknown size', () => {
  test('is asked for with no range and read to its end, whether or not the answer says its length', async () => {
    for (const headers of [{ ...FILE, 'content-length': '10' }, FILE]) {
      const { asked, bytes } = await read({ body: '0123456789', headers })
      expect(await bytes).toBe('0123456789')
      expect(asked.map(request => [request.method, request.headers.range])).toEqual([['GET', undefined]])
    }
  })

  test('is refused when it ends before the length it said, or goes past it', async () => {
    const short = await read({ body: '01234', headers: { ...FILE, 'content-length': '10' } })
    await expect(short.bytes).rejects.toMatchObject({ code: 'unavailable', message: 'The file ended early.' })
    const long = await read({ body: '0123456789', headers: { ...FILE, 'content-length': '5' } })
    await expect(long.bytes).rejects.toMatchObject({ code: 'unavailable', message: 'The file is longer than asked for.' })
  })

  test('is refused as a page of words, as a part, and from anywhere but its start', async () => {
    const page = await read({ body: '<p>Sign in</p>', headers: { 'content-type': 'text/html; charset=utf-8' } })
    await expect(page.bytes).rejects.toMatchObject({ code: 'unavailable', message: 'The file address answered 200.' })
    const part = await read({ status: 206, body: '01234', headers: { ...FILE, 'content-length': '5', 'content-range': 'bytes 0-4/10' } })
    await expect(part.bytes).rejects.toMatchObject({ code: 'unavailable', message: 'The file address answered 206.' })
    const rest = await read({ body: '0123456789', headers: { ...FILE, 'content-length': '10' } }, 5)
    await expect(rest.bytes).rejects.toMatchObject({ code: 'unavailable', message: 'The file address answered 200.' })
  })
})

test('a part of a file is asked for by its range, and the whole file in its place is refused', async () => {
  const { asked, bytes } = await read({ body: '0123456789', headers: { ...FILE, 'content-length': '10' } }, 2, 5)
  await expect(bytes).rejects.toMatchObject({ code: 'unavailable' })
  expect(asked[0]?.headers.range).toBe('bytes=2-4')
})

test.for([[429, 'busy'], [500, 'busy'], [503, 'busy'], [403, 'unavailable'], [404, 'unavailable']] as const)('an address that answers %s is %s', async ([status, code]) => {
  const { bytes } = await read({ status })
  await expect(bytes).rejects.toMatchObject({ code })
})
