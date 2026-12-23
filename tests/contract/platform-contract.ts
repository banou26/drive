// Every documented behaviour of the platform Drive relies on, so the fake and the real FKN rig answer the same.
import type { TestContext } from 'vite-plus/test'

import type { Platform } from '../../src/platform/port'

import { describe, expect, test } from 'vite-plus/test'

import { errorCode } from '../../src/platform/port'

export type ContractControls = {
  signOut: () => Promise<void>
  switchAccount: (name: string) => Promise<void>
  setLocked: (locked: boolean) => Promise<void>
  setRetired: (path: string) => Promise<void>
  setQuotaLimit: (bytes: number) => Promise<void>
  setHourlyCreates: (count: number) => Promise<void>
  advance: (ms: number) => Promise<void>
  hold: (member: 'files.write' | 'files.read') => () => void
  secondDevice: () => Platform
  autoLogin: true
}

export type ContractSubject = { platform: Platform, controls: Partial<ContractControls> }

const HEAVY = 120_000
const MIB = 1_048_576
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const OTHER_KEY = 'HxwdHh8AAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRo'

const bytes = (text: string) => new TextEncoder().encode(text)

const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(() => 'resolved', (error: unknown) => errorCode(error) ?? `untyped: ${String(error)}`)

const need = <K extends keyof ContractControls>(
  ctx: TestContext,
  controls: Partial<ContractControls>,
  ...keys: K[]
): Pick<ContractControls, K> => {
  const missing = keys.filter(key => controls[key] === undefined)
  if (missing.length > 0) ctx.skip(`needs the ${missing.join(', ')} control`)
  return controls as Pick<ContractControls, K>
}

const pausedStream = (first: Uint8Array) => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const stream = new ReadableStream<Uint8Array>({
    start: c => {
      controller = c
      c.enqueue(first)
    },
  })
  return {
    stream,
    finish: (rest: Uint8Array) => {
      controller?.enqueue(rest)
      controller?.close()
    },
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

export const platformContract = (name: string, make: () => ContractSubject | Promise<ContractSubject>) =>
  describe(`platform contract: ${name}`, () => {
    const dir = () => `contract/${crypto.randomUUID()}`

    describe('files', () => {
      // storage.mdx: "a writeFile that resolved has been committed in the account"
      test('write then read answers the same bytes', async () => {
        const { platform } = await make()
        const path = `${dir()}/a.bin`
        await platform.files.write(path, bytes('hello'))
        expect(await platform.files.read(path)).toEqual(bytes('hello'))
      })

      // encryption.md: "the five fields of FileEntry: path, size, contentType, updatedAt"
      test('list answers path, size and updatedAt', async () => {
        const { platform } = await make()
        const path = `${dir()}/a.bin`
        await platform.files.write(path, bytes('four'))
        const entry = (await platform.files.list()).find(item => item.path === path)
        expect(entry).toEqual({ path, size: 4, updatedAt: expect.any(String) })
        expect(Number.isNaN(Date.parse(entry?.updatedAt ?? ''))).toBe(false)
      })

      // port.ts FileEntry: "The service's stamp for the last committed write, an ISO string that moves on every write"
      test('updatedAt strictly increases on every write', async () => {
        const { platform } = await make()
        const base = dir()
        const stamps: string[] = []
        for (const path of [`${base}/a`, `${base}/a`, `${base}/b`, `${base}/a`, `${base}/a`]) {
          await platform.files.write(path, bytes('x'))
          const entry = (await platform.files.list()).find(item => item.path === path)
          stamps.push(entry?.updatedAt ?? '')
        }
        for (let index = 1; index < stamps.length; index++) {
          expect(stamps[index]! > stamps[index - 1]!).toBe(true)
        }
      })

      // port.ts Platform: "`files` is `cloud.fs`: path-addressed, sealed under the account key, last writer wins, no compare-and-set"
      test('write is last writer wins with no compare-and-set', async ctx => {
        const { platform, controls } = await make()
        const { hold, secondDevice } = need(ctx, controls, 'hold', 'secondDevice')
        const other = secondDevice()
        const path = `${dir()}/shared`
        await platform.files.write(path, bytes('base'))
        const release = hold('files.write')
        const late = platform.files.write(path, bytes('first device'))
        await other.files.write(path, bytes('second device'))
        expect(await other.files.read(path)).toEqual(bytes('second device'))
        release()
        await late
        expect(await other.files.read(path)).toEqual(bytes('first device'))
      })

      // storage.mdx: "A readFile of a missing object rejects with StorageNotFoundError"
      test('read of a missing path rejects not-found', async () => {
        const { platform } = await make()
        expect(await codeOf(platform.files.read(`${dir()}/missing`))).toBe('not-found')
      })

      // storage.mdx: "Without an account every call that reaches it rejects with that first message", "unlock() answer false"
      test('signed out, every files member rejects not-connected and unlock answers false', async ctx => {
        const { platform, controls } = await make()
        const { signOut } = need(ctx, controls, 'signOut')
        const path = `${dir()}/a`
        await signOut()
        expect(await codeOf(platform.files.list())).toBe('not-connected')
        expect(await codeOf(platform.files.read(path))).toBe('not-connected')
        expect(await codeOf(platform.files.write(path, bytes('x')))).toBe('not-connected')
        expect(await codeOf(platform.files.remove(path))).toBe('not-connected')
        expect(await codeOf(platform.files.quota())).toBe('not-connected')
        expect(await platform.files.unlock()).toBe(false)
      })

      // encryption.md: "cloud.fs ... reject with StorageLockedError while locked", "unlock() ... true once unlocked"
      test('locked rejects reads and writes until unlock succeeds', async ctx => {
        const { platform, controls } = await make()
        const { setLocked } = need(ctx, controls, 'setLocked')
        const path = `${dir()}/a`
        await platform.files.write(path, bytes('kept'))
        await setLocked(true)
        expect(await codeOf(platform.files.read(path))).toBe('locked')
        expect(await codeOf(platform.files.write(path, bytes('x')))).toBe('locked')
        expect(await platform.files.unlock()).toBe(true)
        expect(await platform.files.read(path)).toEqual(bytes('kept'))
        await platform.files.write(path, bytes('after'))
        expect(await platform.files.read(path)).toEqual(bytes('after'))
      })

      // encryption.md: "every file encrypted before the reset answers fkn:e2e-stale-epoch from then on"
      test('a retired file rejects retired on read', async ctx => {
        const { platform, controls } = await make()
        const { setRetired } = need(ctx, controls, 'setRetired')
        const path = `${dir()}/old`
        await platform.files.write(path, bytes('sealed before a reset'))
        await setRetired(path)
        expect(await codeOf(platform.files.read(path))).toBe('retired')
      })

      // limits.md cloud-fs-path: "1,024 characters, 64 segments, relative, no control character and no empty, . or .. segment"
      // storage.mdx: "The broker refuses .fkn and anything under .fkn/"
      test.each([
        ['empty', ''],
        ['leading slash', '/lead'],
        ['trailing slash', 'trail/'],
        ['empty segment', 'a//b'],
        ['dot segment', 'a/./b'],
        ['dot dot segment', 'a/../b'],
        ['lone dot', '.'],
        ['control character', 'a\u0001b'],
        ['delete character', 'a\u007fb'],
        ['1,025 characters', 'x'.repeat(1025)],
        ['65 segments', Array.from({ length: 65 }, () => 's').join('/')],
        ['reserved .fkn', '.fkn'],
        ['reserved .fkn/', '.fkn/inside'],
      ])('path rule: %s rejects invalid', async (_, path) => {
        const { platform } = await make()
        expect(await codeOf(platform.files.write(path, bytes('x')))).toBe('invalid')
        expect(await codeOf(platform.files.read(path))).toBe('invalid')
        expect(await codeOf(platform.files.remove(path))).toBe('invalid')
      })

      test('path rule: 1,024 characters and 64 segments are accepted', async () => {
        const { platform } = await make()
        const base = dir()
        const long = `${base}/${'x'.repeat(1024 - base.length - 1)}`
        const deep = `${base}/${Array.from({ length: 64 - base.split('/').length }, () => 's').join('/')}`
        expect(long.length).toBe(1024)
        expect(deep.split('/').length).toBe(64)
        await platform.files.write(long, bytes('x'))
        await platform.files.write(deep, bytes('x'))
        expect(await platform.files.read(long)).toEqual(bytes('x'))
        expect(await platform.files.read(deep)).toEqual(bytes('x'))
      })

      // limits.md STORAGE_MAX_OBJECTS: "10,000 objects per account by default ... a new path is refused"
      test('at most 10,000 files', { timeout: HEAVY }, async () => {
        const { platform } = await make()
        const base = dir()
        for (let index = 0; index < 10_000; index++) await platform.files.write(`${base}/${index}`, bytes('x'))
        expect(await codeOf(platform.files.write(`${base}/one-more`, bytes('x')))).toBe('object-cap')
        await platform.files.write(`${base}/0`, bytes('rewrite'))
        expect(await platform.files.read(`${base}/0`)).toEqual(bytes('rewrite'))
      })

      // limits.md STORAGE_MAX_OBJECT_BYTES: "100,000,000 bytes per object by default, one PUT"
      test('one file is at most 100,000,000 bytes', { timeout: HEAVY }, async () => {
        const { platform } = await make()
        const base = dir()
        expect(await codeOf(platform.files.write(`${base}/over`, new Uint8Array(100_000_001)))).toBe('too-large')
        await platform.files.write(`${base}/limit`, new Uint8Array(100_000_000))
        expect((await platform.files.list()).find(item => item.path === `${base}/limit`)?.size).toBe(100_000_000)
        await platform.files.remove(`${base}/limit`)
      })

      // limits.md: "The account totals are what cloud.fs.quota() reports"
      test('file bytes count against the quota', async () => {
        const { platform } = await make()
        const path = `${dir()}/a`
        const before = (await platform.files.quota()).usedBytes
        await platform.files.write(path, new Uint8Array(1000))
        expect((await platform.files.quota()).usedBytes - before).toBe(1000)
        await platform.files.write(path, new Uint8Array(400))
        expect((await platform.files.quota()).usedBytes - before).toBe(400)
        await platform.files.remove(path)
        expect((await platform.files.quota()).usedBytes).toBe(before)
      })

      // errors: "Storage quota exceeded: The account's byte limit would be passed"
      test('a write past the quota rejects quota', async ctx => {
        const { platform, controls } = await make()
        const { setQuotaLimit } = need(ctx, controls, 'setQuotaLimit')
        const base = dir()
        const used = (await platform.files.quota()).usedBytes
        await setQuotaLimit(used + 100)
        await platform.files.write(`${base}/fits`, new Uint8Array(100))
        expect(await codeOf(platform.files.write(`${base}/over`, new Uint8Array(1)))).toBe('quota')
        const quota = await platform.files.quota()
        expect(quota).toEqual({ usedBytes: used + 100, limitBytes: used + 100, remaining: 0 })
      })

      // storage.mdx: "unlink ... of a path that holds no object resolve"
      test('remove of a missing path resolves', async () => {
        const { platform } = await make()
        await expect(platform.files.remove(`${dir()}/missing`)).resolves.toBeUndefined()
      })
    })

    describe('objects', () => {
      // object-storage.mdx "What put returns"
      test('put resolves url, key, size, ready status and created', async () => {
        const { platform } = await make()
        const stored = await platform.objects.put(new Blob([bytes('hello')]))
        expect(stored.url).toMatch(/^https:\/\/cdn\.fkn\.app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        expect(stored.key).toMatch(/^[A-Za-z0-9_-]{43}$/)
        expect(stored).toMatchObject({ size: 5, status: 'ready', created: expect.any(Number) })
        const other = await platform.objects.put(new Blob([bytes('hello')]))
        expect(other.key).not.toBe(stored.key)
      })

      // object-storage.mdx: "Pass key to seal under one your app already holds, and put answers it unchanged"
      test('put with a key answers it unchanged', async () => {
        const { platform } = await make()
        const stored = await platform.objects.put(new Blob([bytes('x')]), { key: KEY })
        expect(stored.key).toBe(KEY)
        expect(new Uint8Array(await (await platform.objects.get(stored.url, KEY)).arrayBuffer())).toEqual(bytes('x'))
      })

      // object-storage.mdx: "Anything else is refused storage: the key is not 32 bytes base64url before the upload starts"
      test('a malformed key rejects invalid on put and get', async () => {
        const { platform } = await make()
        const stored = await platform.objects.put(new Blob([bytes('x')]))
        for (const key of [KEY.slice(1), `${KEY}A`, `${KEY.slice(0, 42)}=`, `${KEY.slice(0, 42)}B`, `${KEY.slice(0, 42)}+`]) {
          expect(await codeOf(platform.objects.put(new Blob([bytes('x')]), { key }))).toBe('invalid')
          expect(await codeOf(platform.objects.get(stored.url, key))).toBe('invalid')
        }
      })

      // object-storage.mdx: "a ReadableStream<Uint8Array> with its size, the exact bytes it will deliver"
      test('a stream needs its exact size', async () => {
        const { platform } = await make()
        const stream = (text: string) => new Blob([bytes(text)]).stream()
        expect(await codeOf(platform.objects.put(stream('four')))).toBe('invalid')
        expect(await codeOf(platform.objects.put(stream('four'), { size: 5 }))).toBe('invalid')
        expect(await codeOf(platform.objects.put(stream('four'), { size: 3 }))).toBe('invalid')
        expect(await codeOf(platform.objects.put(stream('four'), { size: 4.5 }))).toBe('invalid')
        const stored = await platform.objects.put(stream('four'), { size: 4 })
        expect(stored.size).toBe(4)
      })

      // limits.md objects-stored-bytes: "its sealed size, the file plus 28 bytes for every 1 MiB record and 28 bytes for an empty file, from the start of the upload until the delete"
      test('the sealed size counts against the quota from start to delete', async () => {
        const { platform } = await make()
        const used = async () => (await platform.files.quota()).usedBytes
        const before = await used()
        const empty = await platform.objects.put(new Blob([]))
        expect((await used()) - before).toBe(28)
        const paused = pausedStream(new Uint8Array(MIB))
        const upload = platform.objects.put(paused.stream, { size: MIB + 1 })
        await settle()
        expect((await used()) - before).toBe(28 + MIB + 1 + 2 * 28)
        const uploading = (await platform.objects.list()).objects[0]
        expect(uploading).toMatchObject({ status: 'uploading', size: MIB + 1 })
        expect(await codeOf(platform.objects.get(uploading?.url ?? '', KEY))).toBe('not-found')
        paused.finish(new Uint8Array(1))
        const stored = await upload
        expect((await used()) - before).toBe(28 + MIB + 1 + 2 * 28)
        await platform.objects.delete(stored.url)
        await platform.objects.delete(empty.url)
        expect(await used()).toBe(before)
      })

      // object-storage.mdx: "An account holds at most 10,000 objects", errors: "storage: too many stored objects"
      test('at most 10,000 objects', { timeout: HEAVY }, async ctx => {
        const { platform, controls } = await make()
        const { setHourlyCreates } = need(ctx, controls, 'setHourlyCreates')
        await setHourlyCreates(20_000)
        for (let index = 0; index < 10_000; index++) await platform.objects.put(new Blob([]))
        expect(await codeOf(platform.objects.put(new Blob([])))).toBe('object-cap')
      })

      // object-storage.mdx: "An account starts at most 1,000 uploads an hour on a free plan", "A put refused for its arguments ... does not count"
      test('1,000 creates per hour', { timeout: HEAVY }, async ctx => {
        const { platform, controls } = await make()
        const { advance } = need(ctx, controls, 'advance')
        expect(await codeOf(platform.objects.put(new Blob([]), { key: 'bad' }))).toBe('invalid')
        for (let index = 0; index < 1_000; index++) await platform.objects.put(new Blob([]))
        expect(await codeOf(platform.objects.put(new Blob([])))).toBe('rate')
        await advance(3_600_000)
        await platform.objects.put(new Blob([]))
      })

      // object-storage.mdx: "signal aborts the upload and releases the storage it reserved"
      test('signal aborts the put and releases what it reserved', async () => {
        const { platform } = await make()
        const before = (await platform.files.quota()).usedBytes
        const listed = (await platform.objects.list()).objects.length
        const controller = new AbortController()
        const paused = pausedStream(new Uint8Array(10))
        const upload = platform.objects.put(paused.stream, { size: 20, signal: controller.signal })
        await settle()
        expect((await platform.files.quota()).usedBytes).toBeGreaterThan(before)
        controller.abort()
        await expect(upload).rejects.toBeDefined()
        expect((await platform.files.quota()).usedBytes).toBe(before)
        expect((await platform.objects.list()).objects.length).toBe(listed)
      })

      // object-storage.mdx: "calls onProgress as each part lands", parts of 16 MiB
      test('onProgress fires up to the whole size', async () => {
        const { platform } = await make()
        const size = 17 * MIB
        const seen: { loaded: number, total: number }[] = []
        await platform.objects.put(new Blob([new Uint8Array(size)]), { onProgress: progress => seen.push(progress) })
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.every(progress => progress.total === size)).toBe(true)
        expect(seen.map(progress => progress.loaded)).toEqual([...seen.map(progress => progress.loaded)].sort((a, b) => a - b))
        expect(seen.at(-1)?.loaded).toBe(size)
      })

      // object-storage.mdx: "const blob = await storage.get(url, key) // no account needed"
      test('get needs no account', async ctx => {
        const { platform, controls } = await make()
        const { signOut } = need(ctx, controls, 'signOut')
        const stored = await platform.objects.put(new Blob([bytes('public')]))
        await signOut()
        const blob = await platform.objects.get(stored.url, stored.key)
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes('public'))
      })

      // object-storage.mdx: "It must be exactly the service's address and a lowercase UUID, with no query, no trailing slash"
      test('get of a url that names no stored object rejects invalid', async () => {
        const { platform } = await make()
        const stored = await platform.objects.put(new Blob([bytes('x')]))
        for (const url of [
          stored.url.toUpperCase().replace('HTTPS://CDN.FKN.APP', 'https://cdn.fkn.app'),
          `${stored.url}/`,
          `${stored.url}?a=1`,
          stored.url.replace('https://', 'http://'),
          stored.url.replace('cdn.fkn.app', 'cdn.example.com'),
          'https://cdn.fkn.app/not-a-uuid',
        ]) {
          expect(await codeOf(platform.objects.get(url, stored.key))).toBe('invalid')
        }
      })

      // object-storage.mdx: "An object that was never made, was deleted or is still uploading is one answer"
      test('get of a missing or deleted object rejects not-found', async () => {
        const { platform } = await make()
        const never = `https://cdn.fkn.app/${crypto.randomUUID()}`
        expect(await codeOf(platform.objects.get(never, KEY))).toBe('not-found')
        const stored = await platform.objects.put(new Blob([bytes('x')]))
        const held = await platform.objects.get(stored.url, stored.key)
        await platform.objects.delete(stored.url)
        expect(await codeOf(platform.objects.get(stored.url, stored.key))).toBe('not-found')
        expect(await codeOf(held.arrayBuffer())).toBe('not-found')
      })

      // object-storage.mdx: "get resolves before any record is opened, so a wrong key shows on the first read"
      test('a wrong key resolves get and rejects integrity on the first read', async () => {
        const { platform } = await make()
        const stored = await platform.objects.put(new Blob([bytes('sealed')]), { key: KEY })
        const blob = await platform.objects.get(stored.url, OTHER_KEY)
        expect(blob.size).toBe(6)
        expect(await codeOf(blob.arrayBuffer())).toBe('integrity')
        expect(await codeOf(blob.stream().getReader().read())).toBe('integrity')
      })

      // object-storage.mdx: "slice takes Blob.slice's arguments, negative ones counted from the end"
      test('slice takes Blob.slice arguments including negatives', async () => {
        const { platform } = await make()
        const data = Uint8Array.from({ length: 100 }, (_, index) => index)
        const stored = await platform.objects.put(new Blob([data]))
        const blob = await platform.objects.get(stored.url, stored.key)
        const read = async (part: { arrayBuffer: () => Promise<ArrayBuffer> }) => new Uint8Array(await part.arrayBuffer())
        const reference = new Blob([data])
        for (const [start, end] of [[-10, undefined], [10, -10], [5, 2], [-200, 3], [50, 500], [undefined, undefined]]) {
          const part = blob.slice(start, end)
          const expected = new Uint8Array(await reference.slice(start, end).arrayBuffer())
          expect(part.size).toBe(expected.length)
          expect(await read(part)).toEqual(expected)
        }
        expect(await read(blob.slice(10, 60).slice(-5))).toEqual(data.slice(55, 60))
        const streamed = await new Response(blob.slice(-3).stream()).arrayBuffer()
        expect(new Uint8Array(streamed)).toEqual(data.slice(97))
      })

      // object-storage.mdx: "list answers your app's objects a page at a time, newest first"
      test('list is newest first', async () => {
        const { platform } = await make()
        const urls = []
        for (let index = 0; index < 3; index++) urls.push((await platform.objects.put(new Blob([bytes(`${index}`)]))).url)
        expect((await platform.objects.list()).objects.slice(0, 3).map(object => object.url)).toEqual(urls.reverse())
      })

      // object-storage.mdx: "limit is 1 to 1,000", "cursor is present only while more objects remain", "never a key"
      test('list limit range, cursor paging and no key', async () => {
        const { platform } = await make()
        for (const limit of [0, 1_001, 1.5]) expect(await codeOf(platform.objects.list({ limit }))).toBe('invalid')
        expect(await codeOf(platform.objects.list({ cursor: 'made up' }))).toBe('invalid')
        const urls = []
        for (let index = 0; index < 3; index++) urls.push((await platform.objects.put(new Blob([bytes(`${index}`)]))).url)
        const seen: string[] = []
        let page = await platform.objects.list({ limit: 2 })
        seen.push(...page.objects.map(object => object.url))
        expect(page.cursor).toEqual(expect.any(String))
        page = await platform.objects.list({ limit: 2, cursor: page.cursor })
        seen.push(...page.objects.map(object => object.url))
        expect(page.cursor).toBeUndefined()
        expect(seen).toEqual([...urls].reverse())
        expect(page.objects.every(object => !('key' in object))).toBe(true)
        expect(Object.keys(page.objects[0] ?? {}).sort()).toEqual(['created', 'size', 'status', 'url'])
      })

      // object-storage.mdx: "limit is 1 to 1,000, and 1,000 when absent"
      test('list answers 1,000 when limit is absent', { timeout: HEAVY }, async ctx => {
        const { platform, controls } = await make()
        const { setHourlyCreates } = need(ctx, controls, 'setHourlyCreates')
        await setHourlyCreates(2_000)
        for (let index = 0; index < 1_001; index++) await platform.objects.put(new Blob([]))
        const page = await platform.objects.list()
        expect(page.objects.length).toBe(1_000)
        const rest = await platform.objects.list({ cursor: page.cursor })
        expect(rest.objects.length).toBe(1)
        expect(rest.cursor).toBeUndefined()
      })

      // object-storage.mdx: "delete resolves for an object already gone too", "its storage stops counting"
      test('delete resolves for a missing url and frees the quota', async () => {
        const { platform } = await make()
        await expect(platform.objects.delete(`https://cdn.fkn.app/${crypto.randomUUID()}`)).resolves.toBeUndefined()
        const before = (await platform.files.quota()).usedBytes
        const stored = await platform.objects.put(new Blob([new Uint8Array(10)]))
        expect((await platform.files.quota()).usedBytes - before).toBe(38)
        await platform.objects.delete(stored.url)
        await platform.objects.delete(stored.url)
        expect((await platform.files.quota()).usedBytes).toBe(before)
      })

      // object-storage.mdx: "against the same quota as its files ... cloud.fs.quota() includes it"
      test('quota reports files and objects together', async ctx => {
        const { platform, controls } = await make()
        const { setQuotaLimit } = need(ctx, controls, 'setQuotaLimit')
        const before = (await platform.files.quota()).usedBytes
        await platform.files.write(`${dir()}/a`, new Uint8Array(50))
        await platform.objects.put(new Blob([new Uint8Array(22)]))
        expect((await platform.files.quota()).usedBytes - before).toBe(100)
        await setQuotaLimit(before + 100)
        expect(await codeOf(platform.files.write(`${dir()}/b`, new Uint8Array(1)))).toBe('quota')
        expect(await codeOf(platform.objects.put(new Blob([])))).toBe('quota')
      })

      // object-storage.mdx: "storage: storing needs an account: put, list or delete ran with no account"
      test('put, list and delete without an account reject denied', async ctx => {
        const { platform, controls } = await make()
        const { signOut } = need(ctx, controls, 'signOut')
        const stored = await platform.objects.put(new Blob([bytes('x')]))
        expect(await platform.objects.available()).toBe(true)
        await signOut()
        expect(await platform.objects.available()).toBe(false)
        expect(await codeOf(platform.objects.put(new Blob([])))).toBe('denied')
        expect(await codeOf(platform.objects.list())).toBe('denied')
        expect(await codeOf(platform.objects.delete(stored.url))).toBe('denied')
      })
    })

    describe('account', () => {
      // account.md: info() answers the signed-in account, or null
      test('info answers the account, null once signed out', async ctx => {
        const { platform, controls } = await make()
        const { signOut } = need(ctx, controls, 'signOut')
        const info = await platform.account.info()
        expect(Object.keys(info ?? {}).sort()).toEqual(['id', 'image', 'name', 'premium', 'premiumUntil'])
        expect(info?.name).toEqual(expect.any(String))
        await signOut()
        expect(await platform.account.info()).toBeNull()
      })

      // account.md: logout() disconnects, login() connects
      test('logout signs out and login signs back in', async ctx => {
        const { platform, controls } = await make()
        need(ctx, controls, 'autoLogin')
        const name = (await platform.account.info())?.name
        await platform.account.logout()
        expect(await platform.account.info()).toBeNull()
        expect(await platform.account.login()).toBe(true)
        expect((await platform.account.info())?.name).toBe(name)
      })

      // account.md onChange: "change.switched says which"
      test('onChange reports a switch until unsubscribed', async ctx => {
        const { platform, controls } = await make()
        const { switchAccount } = need(ctx, controls, 'switchAccount')
        const changes: { switched: boolean }[] = []
        const stop = await platform.account.onChange(change => changes.push(change))
        await switchAccount('someone else')
        expect(changes).toEqual([{ switched: true }])
        expect((await platform.account.info())?.name).toBe('someone else')
        stop()
        await switchAccount('a third account')
        expect(changes).toEqual([{ switched: true }])
      })

      // cloud/fs StorageAccountChangedError: "a call made before this page learned of an account switch never lands in the new account"
      test('a files call made before a switch rejects account-changed and lands nowhere', async ctx => {
        const { platform, controls } = await make()
        const { hold, switchAccount } = need(ctx, controls, 'hold', 'switchAccount')
        const path = `${dir()}/pinned`
        const release = hold('files.write')
        const write = platform.files.write(path, bytes('x'))
        await switchAccount('someone else')
        release()
        expect(await codeOf(write)).toBe('account-changed')
        expect(await codeOf(platform.files.read(path))).toBe('not-found')
      })
    })
  })
