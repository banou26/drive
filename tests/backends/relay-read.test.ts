// The owner's rule: every request leaves from the browser, and the FKN relay only ever makes a ranged GET of an S3
// object the browser was refused, as a presigned url, so it never sees a credential. WebDAV never goes through it.
import type { S3Config } from '../../src/domain/types'
import type { Platform } from '../../src/platform/port'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { createS3Store } from '../../src/backends/raw/s3'
import { createWebDavStore } from '../../src/backends/raw/webdav'
import { createRelayRead, PRESIGN_WINDOW_MS, presignTime } from '../../src/backends/relay-read'
import { readAll } from '../../src/crypto/bytes'

const SECRET = 'SECRETKEYVALUE0123456789abcdefSECRET'
const OBJECT = new TextEncoder().encode('0123456789abcdef')
const START = Date.UTC(2026, 10, 27, 10, 1, 0)

const config = (encrypted: boolean): S3Config & { encrypted: boolean } => ({
  kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.test', region: 'eu-west-1', bucket: 'box',
  accessKeyId: 'AKIDEXAMPLE', secretAccessKey: SECRET, prefix: 'drive', pathStyle: true, encrypted,
})

type Seen = { url: string, method: string, headers: Record<string, string> }

const original = globalThis.fetch

afterEach(() => {
  globalThis.fetch = original
})

/** Every browser request is recorded; GETs and, with `all`, every other method too, are refused as CORS refuses them. */
const browser = (blocked: { gets: boolean, all?: boolean }) => {
  const seen: Seen[] = []
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    seen.push({ url, method, headers: { ...init.headers as Record<string, string> } })
    if (blocked.all || (blocked.gets && method === 'GET')) throw new TypeError('Failed to fetch')
    return new Response(method === 'GET' ? OBJECT : null, { status: 200, headers: { 'content-length': String(OBJECT.length), etag: '"e"' } })
  }) as typeof fetch
  return seen
}

const relay = () => {
  const calls: { url: string, init: unknown }[] = []
  const stub: Platform['relay'] = {
    fetch: async (url, init) => {
      calls.push({ url, init })
      const range = /bytes=(\d+)-(\d+)/.exec(init?.headers?.range ?? '')
      return new Response(OBJECT.slice(Number(range?.[1]), Number(range?.[2]) + 1), { status: 206 })
    },
  }
  return { stub, calls }
}

const text = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await readAll(stream))

describe('an encrypted S3 backend', () => {
  test('reads from the browser first, and only a refused GET goes to the relay', async () => {
    const seen = browser({ gets: false })
    const { stub, calls } = relay()
    const store = createS3Store(config(true), { relay: stub, now: () => START })
    expect(await text(store.read('objects/a', 2, 6))).toBe('2345')
    expect(seen.map(each => each.method)).toEqual(['GET'])
    expect(seen[0]!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 /)
    expect(calls).toEqual([])
  })

  test('a blocked GET is made by the relay as a presigned url, with no credential anywhere in it', async () => {
    const seen = browser({ gets: true })
    const { stub, calls } = relay()
    const store = createS3Store(config(true), { relay: stub, now: () => START })
    expect(await text(store.read('objects/a', 2, 6))).toBe('2345')
    expect(seen.map(each => each.method)).toEqual(['GET'])
    expect(calls).toHaveLength(1)
    const [call] = calls
    const url = new URL(call!.url)
    expect(url.origin + url.pathname).toBe('https://s3.example.test/box/drive/objects/a')
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900')
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    expect(call!.init).toMatchObject({ headers: { range: 'bytes=2-5' } })
    expect(Object.keys((call!.init as { headers: object }).headers)).toEqual(['range'])
    expect(JSON.stringify(call)).not.toMatch(/authorization/i)
    expect(JSON.stringify(call)).not.toContain(SECRET)
  })

  test('once refused, later reads go to the relay without trying the browser again', async () => {
    const seen = browser({ gets: true })
    const { stub, calls } = relay()
    const store = createS3Store(config(true), { relay: stub, now: () => START })
    await text(store.read('objects/a', 0, 4))
    await text(store.read('objects/b', 4, 8))
    expect(seen.filter(each => each.method === 'GET')).toHaveLength(1)
    expect(calls).toHaveLength(2)
  })

  test('a write, head, list, copy or remove that is blocked never reaches the relay', async () => {
    browser({ gets: true, all: true })
    const { stub, calls } = relay()
    const store = createS3Store(config(true), { relay: stub, now: () => START })
    await expect(store.put('objects/a', new Blob(['x']))).rejects.toMatchObject({ code: 'blocked' })
    await expect(store.size('objects/a')).rejects.toMatchObject({ code: 'blocked' })
    await expect(store.list('objects')).rejects.toMatchObject({ code: 'blocked' })
    await expect(store.copy('objects/a', 'objects/b')).rejects.toMatchObject({ code: 'blocked' })
    await expect(store.remove('objects/a')).rejects.toMatchObject({ code: 'blocked' })
    expect(calls).toEqual([])
  })

  test('the same range asked again inside one presign window is the very same request', async () => {
    browser({ gets: true })
    const { stub, calls } = relay()
    let now = START
    const store = createS3Store(config(true), { relay: stub, now: () => now })
    await text(store.read('objects/a', 0, 4))
    now = START + 60_000
    await text(store.read('objects/a', 0, 4))
    now = presignTime(START) + PRESIGN_WINDOW_MS
    await text(store.read('objects/a', 0, 4))
    expect(JSON.stringify(calls[0])).toBe(JSON.stringify(calls[1]))
    expect(calls[2]!.url).not.toBe(calls[0]!.url)
    expect(new URL(calls[0]!.url).searchParams.get('X-Amz-Date')).toBe('20261127T100000Z')
    expect(new URL(calls[2]!.url).searchParams.get('X-Amz-Date')).toBe('20261127T100500Z')
  })
})

describe('a create-only write', () => {
  const answering = (statuses: Record<string, number>) => {
    const seen: string[] = []
    globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      seen.push(`${method} ${(init.headers as Record<string, string>)['if-none-match'] ?? ''}`.trim())
      return new Response(null, { status: statuses[method] ?? 200 })
    }) as typeof fetch
    return seen
  }

  test('goes ahead under If-None-Match when the credentials may not look the key up', async () => {
    const seen = answering({ HEAD: 403 })
    await createS3Store(config(true)).put('objects/a', new Blob(['x']), { createOnly: true })
    expect(seen).toEqual(['HEAD', 'PUT *'])
  })

  test('rejects exists when the host refuses the condition, and denied when it refuses the write', async () => {
    answering({ HEAD: 404, PUT: 412 })
    await expect(createS3Store(config(true)).put('objects/a', new Blob(['x']), { createOnly: true })).rejects.toMatchObject({ code: 'exists' })
    answering({ HEAD: 403, PUT: 403 })
    await expect(createS3Store(config(true)).put('objects/a', new Blob(['x']), { createOnly: true })).rejects.toMatchObject({ code: 'denied' })
  })
})

describe('a readable S3 backend', () => {
  test('a blocked GET is made by the relay as a presigned url too, with no credential anywhere in it', async () => {
    const seen = browser({ gets: true })
    const { stub, calls } = relay()
    const store = createS3Store(config(false), { relay: stub, now: () => START })
    expect(await text(store.read('Docs/a.txt', 2, 6))).toBe('2345')
    expect(seen.map(each => each.method)).toEqual(['GET'])
    expect(calls).toHaveLength(1)
    const [call] = calls
    const url = new URL(call!.url)
    expect(url.origin + url.pathname).toBe('https://s3.example.test/box/drive/Docs/a.txt')
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
    expect(Object.keys((call!.init as { headers: object }).headers)).toEqual(['range'])
    expect(JSON.stringify(call)).not.toMatch(/authorization/i)
    expect(JSON.stringify(call)).not.toContain(SECRET)
  })

  test('a blocked write still never reaches the relay', async () => {
    browser({ gets: true, all: true })
    const { stub, calls } = relay()
    const store = createS3Store(config(false), { relay: stub, now: () => START })
    await expect(store.put('Docs/a.txt', new Blob(['x']))).rejects.toMatchObject({ code: 'blocked' })
    await expect(store.remove('Docs/a.txt')).rejects.toMatchObject({ code: 'blocked' })
    expect(calls).toEqual([])
  })
})

describe('everything else never reaches the relay', () => {

  test('a WebDAV backend, encrypted or not', async () => {
    browser({ gets: true })
    const { stub, calls } = relay()
    const store = createWebDavStore({ kind: 'webdav', name: 'Box', url: 'https://dav.example.test/f/', auth: { token: 't' } })
    await expect(text(store.read('a', 0, 4))).rejects.toMatchObject({ code: 'blocked' })
    const read = createRelayRead({ kind: 'webdav' }, stub)
    const refused = () => Promise.reject(Object.assign(new Error('refused'), { code: 'blocked' }))
    await expect(read(refused, async () => 'https://dav.example.test/f/a', 'bytes=0-3')).rejects.toMatchObject({ code: 'blocked' })
    expect(calls).toEqual([])
  })

  test('a GET refused for another reason than blocked', async () => {
    const { stub, calls } = relay()
    const read = createRelayRead({ kind: 's3' }, stub)
    const denied = () => Promise.reject(Object.assign(new Error('denied'), { code: 'denied' }))
    await expect(read(denied, async () => 'https://s3.example.test/x', 'bytes=0-3')).rejects.toMatchObject({ code: 'denied' })
    expect(calls).toEqual([])
  })
})
