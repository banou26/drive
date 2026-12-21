// Every store promises the same thing to the external backend, and a store that only passes against a stub has
// never met a real server's quirks, so the contract runs against real S3 and WebDAV servers. `npm run test:integration`
// starts them and passes their addresses in DRIVE_S3, DRIVE_DAV and DRIVE_SEAWEED.
import type { S3Config, WebDavConfig } from '../../src/domain/types'

import { afterEach, beforeAll, describe, expect, test } from 'vite-plus/test'

import { createS3Store } from '../../src/backends/raw/s3'
import { EMPTY_SHA256, signRequest } from '../../src/backends/raw/sigv4'
import { createWebDavStore } from '../../src/backends/raw/webdav'
import { readAll } from '../../src/crypto/bytes'
import { createMemoryStore } from '../fake/raw'
import { rawContract } from './raw-contract'

const required = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: run npm run test:integration`)
  return JSON.parse(value) as Record<string, string>
}

const run = `run-${crypto.randomUUID().slice(0, 8)}`

const s3Config = (name: string, prefix = `${run}/drive`): S3Config & { encrypted: boolean } => {
  const server = required(name)
  return {
    kind: 's3', name: 'Local', endpoint: server.endpoint!, region: 'us-east-1', bucket: server.bucket!,
    accessKeyId: server.accessKeyId!, secretAccessKey: server.secretAccessKey!, prefix, pathStyle: true, encrypted: true,
  }
}

const s3Stores = (config: S3Config & { encrypted: boolean }) =>
  ({ store: createS3Store(config), wrong: createS3Store({ ...config, secretAccessKey: 'not-the-secret' }) })

const createBucket = async (config: S3Config) => {
  const signed = await signRequest(config, { method: 'PUT', key: '', payload: EMPTY_SHA256, now: Date.now() })
  const response = await fetch(signed.url, { method: 'PUT', headers: signed.headers })
  if (!response.ok && response.status !== 409) throw new Error(`CreateBucket answered ${response.status}`)
}

describe('S3 on rclone, path style', () => {
  rawContract(async () => s3Stores(s3Config('DRIVE_S3')))
})

describe('S3 on SeaweedFS, path style', () => {
  rawContract(async () => {
    await createBucket(s3Config('DRIVE_SEAWEED'))
    return s3Stores(s3Config('DRIVE_SEAWEED'))
  })
})

const MIB = 1_048_576
const original = globalThis.fetch

/** Another writer puts `path` between the store's existence check and its write. */
const raceOn = (path: string, other: () => Promise<void>) => {
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const response = await original(url, init)
    if (init.method === 'HEAD' && new URL(url).pathname.endsWith(`/${path}`)) await other()
    return response
  }) as typeof fetch
}

const text = async (stream: ReadableStream<Uint8Array>) => new TextDecoder().decode(await readAll(stream))

// A server that answers 412 early may close the connection, and Node's fetch can reuse that socket once.
const afterRefusal = async <T>(look: () => Promise<T>): Promise<T> => look().catch(look)

describe('S3 on SeaweedFS, which honours If-None-Match on PutObject and CompleteMultipartUpload', () => {
  const config = () => s3Config('DRIVE_SEAWEED', `${run}/race`)

  beforeAll(async () => createBucket(config()))

  afterEach(() => {
    globalThis.fetch = original
  })

  test('a createOnly put that loses a race with another writer rejects exists and leaves their bytes', async () => {
    const store = createS3Store(config())
    raceOn('put.txt', () => createS3Store(config()).put('put.txt', new Blob(['theirs'])))
    await expect(store.put('put.txt', new Blob(['mine!!']), { createOnly: true })).rejects.toMatchObject({ code: 'exists' })
    globalThis.fetch = original
    expect(await afterRefusal(() => text(store.read('put.txt', 0, 6)))).toBe('theirs')
  })

  test('a createOnly multipart put that loses the race rejects exists at completion', async () => {
    const store = createS3Store(config(), { partSize: 5 * MIB })
    raceOn('multi.bin', () => createS3Store(config()).put('multi.bin', new Blob(['theirs'])))
    await expect(store.put('multi.bin', new Blob([new Uint8Array(6 * MIB)]), { createOnly: true })).rejects.toMatchObject({ code: 'exists' })
    globalThis.fetch = original
    expect(await afterRefusal(() => store.size('multi.bin'))).toBe(6)
  })

  test('a copy above the single copy limit is made in parts', async () => {
    const store = createS3Store(config(), { copyLimit: 5 * MIB })
    const bytes = Uint8Array.from({ length: 12 * MIB }, (_, index) => (index * 13) & 255)
    await store.put('large.bin', new Blob([bytes]))
    await store.copy('large.bin', 'large-copy.bin', { createOnly: true })
    expect(await store.size('large-copy.bin')).toBe(12 * MIB)
    const back = await readAll(store.read('large-copy.bin', 0, 12 * MIB))
    expect(back.findIndex((byte, index) => byte !== bytes[index])).toBe(-1)
    await expect(store.copy('large.bin', 'large-copy.bin', { createOnly: true })).rejects.toMatchObject({ code: 'exists' })
  })
})

describe('WebDAV, basic auth', () => {
  rawContract(async () => {
    const server = required('DRIVE_DAV')
    const auth = { username: server.username!, password: server.password! }
    const config: WebDavConfig = { kind: 'webdav', name: 'Local', url: `${server.url}${run}/`, auth }
    const made = await fetch(config.url, { method: 'MKCOL', headers: { authorization: `Basic ${btoa(`${auth.username}:${auth.password}`)}` } })
    if (made.status !== 201) throw new Error(`MKCOL ${config.url} answered ${made.status}`)
    return { store: createWebDavStore(config), wrong: createWebDavStore({ ...config, auth: { ...auth, password: 'not-the-password' } }) }
  })
})

describe('memory', () => {
  rawContract(async () => {
    const wrong = createMemoryStore()
    wrong.state.fail = 'denied'
    return { store: createMemoryStore().store, wrong: wrong.store }
  })
})
