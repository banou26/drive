import { describe, expect, test } from 'vite-plus/test'

import {
  buildS3Target,
  createExternalAdapter,
  createLocalFolderAdapter,
  createMemoryLocalHandleStore,
  encodeS3KeyPath,
  isObjectExistsError,
  signS3Request,
  type LocalDirectoryHandle,
  type LocalFileHandle,
} from '../../src/drive/adapters'
import { createRangedHttpReadable, MAX_BUFFERED_ADAPTER_BYTES } from '../../src/drive/adapters/types'
import { createS3Adapter } from '../../src/drive/adapters/s3'
import { createWebDavAdapter } from '../../src/drive/adapters/webdav'
import type { HttpTransport } from '../../src/drive/http-transport'
import type { LocalFolderBackendConfig, S3BackendConfig, WebDavBackendConfig } from '../../src/drive/types'

type MemoryFsDir = {
  kind: 'dir'
  name: string
  dirs: Map<string, MemoryFsDir>
  files: Map<string, Uint8Array>
}

const makeMemFsHandle = (node: MemoryFsDir, permission: PermissionState = 'granted'): LocalDirectoryHandle => ({
  kind: 'directory',
  name: node.name,
  queryPermission: async () => permission,
  requestPermission: async () => permission,
  getDirectoryHandle: async (name, opts) => {
    let sub = node.dirs.get(name)
    if (!sub) {
      if (!opts?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
      sub = { kind: 'dir', name, dirs: new Map(), files: new Map() }
      node.dirs.set(name, sub)
    }
    return makeMemFsHandle(sub, permission)
  },
  getFileHandle: async (name, opts): Promise<LocalFileHandle> => {
    const existing = node.files.get(name)
    if (!existing && !opts?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
    return {
      kind: 'file',
      name,
      getFile: async () => {
        const bytes = node.files.get(name)
        if (!bytes) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
        return new File([new Uint8Array(bytes)], name)
      },
      createWritable: async () => {
        const chunks: Uint8Array[] = []
        return {
          write: async (chunk) => {
            if (chunk instanceof Blob) chunks.push(new Uint8Array(await chunk.arrayBuffer()))
            else chunks.push(new Uint8Array(chunk))
          },
          close: async () => {
            const total = chunks.reduce((n, c) => n + c.byteLength, 0)
            const out = new Uint8Array(total)
            let off = 0
            for (const c of chunks) {
              out.set(c, off)
              off += c.byteLength
            }
            node.files.set(name, out)
          },
          abort: async () => { chunks.length = 0 },
        }
      },
    }
  },
  removeEntry: async (name) => {
    if (!node.files.delete(name) && !node.dirs.delete(name)) {
      throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
    }
  },
})

const createInMemoryS3Transport = (
  objects: Map<string, Uint8Array>,
  options: { ignoreRangeOnGet?: boolean, omitEtagOnMultipart?: boolean, copyXmlError200?: boolean } = {},
) => {
  const uploads = new Map<string, Map<number, Uint8Array>>()
  const calls: Array<{ method: string, url: string, headers: Headers, allowRelay?: boolean }> = []

  const transport: HttpTransport = {
    request: async (urlStr, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const headers = new Headers(init.headers)
      calls.push({ method, url: urlStr, headers, allowRelay: init.allowRelay })
      const url = new URL(urlStr)
      const pathParts = url.pathname.replace(/^\/+/, '').split('/')
      const key = pathParts.slice(1).map(decodeURIComponent).join('/')
      const bodyBytes = init.body === undefined || init.body === null
        ? new Uint8Array(0)
        : typeof init.body === 'string'
          ? new TextEncoder().encode(init.body)
          : init.body instanceof Uint8Array
            ? new Uint8Array(init.body)
            : new Uint8Array(await new Blob([init.body as BlobPart]).arrayBuffer())

      if (method === 'GET' && url.searchParams.get('list-type') === '2') {
        return { response: new Response('<ListBucketResult/>', { status: 200 }), via: 'direct' }
      }

      if (method === 'POST' && url.searchParams.has('uploads')) {
        const uploadId = `up-${uploads.size + 1}`
        uploads.set(uploadId, new Map())
        return { response: new Response(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`, { status: 200 }), via: 'direct' }
      }

      if (method === 'PUT' && url.searchParams.has('partNumber') && url.searchParams.has('uploadId')) {
        const uploadId = url.searchParams.get('uploadId')!
        const partNumber = Number(url.searchParams.get('partNumber'))
        uploads.get(uploadId)?.set(partNumber, bodyBytes)
        const resHeaders = new Headers()
        if (!options.omitEtagOnMultipart) resHeaders.set('ETag', `"etag-${partNumber}"`)
        return { response: new Response(null, { status: 200, headers: resHeaders }), via: 'direct' }
      }

      if (method === 'POST' && url.searchParams.has('uploadId')) {
        if (headers.get('if-none-match') === '*' && objects.has(key)) {
          return { response: new Response('PreconditionFailed', { status: 412 }), via: 'direct' }
        }
        const uploadId = url.searchParams.get('uploadId')!
        const partMap = uploads.get(uploadId)
        if (!partMap) return { response: new Response('NoSuchUpload', { status: 404 }), via: 'direct' }
        const sorted = Array.from(partMap.entries()).sort((a, b) => a[0] - b[0])
        const total = sorted.reduce((n, [, b]) => n + b.byteLength, 0)
        const merged = new Uint8Array(total)
        let off = 0
        for (const [, buf] of sorted) {
          merged.set(buf, off)
          off += buf.byteLength
        }
        objects.set(key, merged)
        uploads.delete(uploadId)
        return { response: new Response('<CompleteMultipartUploadResult/>', { status: 200 }), via: 'direct' }
      }

      if (method === 'PUT' && headers.has('x-amz-copy-source')) {
        if (options.copyXmlError200) {
          return {
            response: new Response('<?xml version="1.0"?><Error><Code>InternalError</Code><Message>Async copy error</Message></Error>', { status: 200 }),
            via: 'direct',
          }
        }
        if (headers.get('if-none-match') === '*' && objects.has(key)) {
          return { response: new Response('PreconditionFailed', { status: 412 }), via: 'direct' }
        }
        const srcRaw = decodeURIComponent(headers.get('x-amz-copy-source')!.replace(/^\/[^/]+\//, ''))
        const existing = objects.get(srcRaw)
        if (!existing) return { response: new Response('NoSuchKey', { status: 404 }), via: 'direct' }
        objects.set(key, existing.slice())
        return { response: new Response('<CopyObjectResult/>', { status: 200 }), via: 'direct' }
      }

      if (method === 'PUT') {
        if (headers.get('if-none-match') === '*' && objects.has(key)) {
          return { response: new Response('PreconditionFailed', { status: 412 }), via: 'direct' }
        }
        objects.set(key, bodyBytes)
        return { response: new Response(null, { status: 200, headers: { ETag: '"single"' } }), via: 'direct' }
      }

      if (method === 'GET') {
        const data = objects.get(key)
        if (!data) return { response: new Response('NoSuchKey', { status: 404 }), via: 'direct' }
        const range = headers.get('range')
        if (range && !options.ignoreRangeOnGet) {
          if (data.byteLength === 0) {
            return { response: new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */0' } }), via: 'direct' }
          }
          const m = /^bytes=(\d+)-(\d+)$/.exec(range)
          if (m) {
            const s = Number(m[1])
            const e = Math.min(data.byteLength - 1, Number(m[2]))
            const slice = data.slice(s, e + 1)
            return {
              response: new Response(slice, {
                status: 206,
                headers: {
                  'Content-Range': `bytes ${s}-${e}/${data.byteLength}`,
                  'Content-Length': String(slice.byteLength),
                },
              }),
              via: 'direct',
            }
          }
        }
        return {
          response: new Response(new Uint8Array(data), { status: 200, headers: { 'Content-Length': String(data.byteLength) } }),
          via: 'direct',
        }
      }

      if (method === 'DELETE') {
        if (url.searchParams.has('uploadId')) uploads.delete(url.searchParams.get('uploadId')!)
        else objects.delete(key)
        return { response: new Response(null, { status: 204 }), via: 'direct' }
      }

      return { response: new Response('MethodNotAllowed', { status: 405 }), via: 'direct' }
    },
  }

  return { transport, calls }
}

describe('storage adapters', () => {
  test('S3 SigV4 constructs canonical path-style and virtual-hosted targets and signatures', async () => {
    expect(encodeS3KeyPath('folder name/a+b.txt')).toBe('folder%20name/a%2Bb.txt')

    const pathTarget = buildS3Target(
      { endpoint: 'https://r2.example.com', bucket: 'my-bucket', forcePathStyle: true },
      'dir/hello world.txt',
      [['uploadId', 'id 1']],
    )
    expect(pathTarget.url).toBe('https://r2.example.com/my-bucket/dir/hello%20world.txt?uploadId=id%201')

    const vhostTarget = buildS3Target(
      { endpoint: 'https://s3.us-east-1.amazonaws.com', bucket: 'my-bucket', forcePathStyle: false },
      'photo.jpg',
    )
    expect(vhostTarget.url).toBe('https://my-bucket.s3.us-east-1.amazonaws.com/photo.jpg')

    // Dotted or uppercase bucket names fall back to path-style addressing
    const dottedTarget = buildS3Target(
      { endpoint: 'https://s3.us-east-1.amazonaws.com', bucket: 'my.dotted.bucket', forcePathStyle: false },
      'photo.jpg',
    )
    expect(dottedTarget.url).toBe('https://s3.us-east-1.amazonaws.com/my.dotted.bucket/photo.jpg')

    const signed = await signS3Request({
      config: {
        endpoint: 'https://s3.us-east-1.amazonaws.com',
        bucket: 'my-bucket',
        region: 'us-east-1',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        forcePathStyle: true,
      },
      method: 'PUT',
      key: 'a/b c.txt',
      body: new TextEncoder().encode('hello'),
      now: new Date('2026-11-26T00:00:00.000Z'),
    })
    expect(signed.headers['x-amz-date']).toBe('20261126T000000Z')
    expect(signed.headers['x-amz-content-sha256']).toBe(
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    )
    expect(signed.headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261126\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    )
  })

  test('S3 adapter handles single PUT, multipart PUT, ranged GET, 416 empty read, move, delete, and testConnection', async () => {
    const s3Cfg: S3BackendConfig = {
      id: 's3-test',
      kind: 's3',
      name: 'Mock S3',
      endpoint: 'https://s3.example.com',
      bucket: 'drive',
      region: 'auto',
      accessKeyId: 'AKIA',
      secretAccessKey: 'SECRET',
      prefix: 'sub',
      forcePathStyle: true,
      encrypted: false,
      mirror: false,
      createdAt: 1,
      updatedAt: 1,
    }

    const store = new Map<string, Uint8Array>()
    const { transport, calls } = createInMemoryS3Transport(store)
    const adapter = createS3Adapter(s3Cfg, transport, { multipartThresholdBytes: 100 })

    // Test connection succeeds and cleans probe
    const probe = await adapter.testConnection()
    expect(probe.ok).toBe(true)
    expect(probe.canWrite).toBe(true)
    expect(Array.from(store.keys())).toEqual([])

    // Unencrypted S3 backend never enables relay fallback
    expect(calls.every((c) => c.allowRelay === false)).toBe(true)

    // Single PUT & 0-byte 416 probe & createOnly 412 collision protection
    await adapter.putRaw('empty.txt', new Blob([]), { createOnly: true })
    await expect(
      adapter.putRaw('empty.txt', new Blob([new Uint8Array([1])]), { createOnly: true }),
    ).rejects.toSatisfy((err: unknown) => isObjectExistsError(err))

    const emptyRead = await adapter.getRaw('empty.txt')
    expect(emptyRead.size).toBe(0)
    expect((await emptyRead.arrayBuffer()).byteLength).toBe(0)

    // Multipart PUT (> 100 bytes threshold)
    const multiPayload = new Uint8Array(260)
    for (let i = 0; i < multiPayload.length; i++) multiPayload[i] = i & 0xff
    await adapter.putRaw('Trips/day 1.bin', new Blob([multiPayload]), { createOnly: true })
    expect(store.get('sub/Trips/day 1.bin')).toEqual(multiPayload)

    // Ranged read
    const readable = await adapter.getRaw('Trips/day 1.bin')
    expect(readable.size).toBe(260)
    expect(new Uint8Array(await readable.slice(50, 120).arrayBuffer())).toEqual(multiPayload.subarray(50, 120))

    // Copy + explicit delete, and createOnly collision guard
    await adapter.copyRaw?.('Trips/day 1.bin', 'Archive/day 2.bin', { createOnly: true })
    await expect(
      adapter.copyRaw?.('Trips/day 1.bin', 'Archive/day 2.bin', { createOnly: true }),
    ).rejects.toSatisfy((err: unknown) => isObjectExistsError(err))
    expect(await adapter.exists('Trips/day 1.bin')).toBe(true)
    expect(await adapter.exists('Archive/day 2.bin')).toBe(true)
    await adapter.deleteRaw('Trips/day 1.bin')
    expect(await adapter.exists('Trips/day 1.bin')).toBe(false)

    // Delete
    await adapter.deleteRaw('Archive/day 2.bin')
    expect(await adapter.exists('Archive/day 2.bin')).toBe(false)

    // S3 HTTP 200 XML <Error> on CopyObject rejects loudly
    store.set('sub/src.bin', new Uint8Array([1, 2]))
    const xmlErrTransport = createInMemoryS3Transport(store, { copyXmlError200: true }).transport
    const xmlErrAdapter = createS3Adapter(s3Cfg, xmlErrTransport)
    await expect(xmlErrAdapter.copyRaw?.('src.bin', 'dst.bin')).rejects.toThrow(/Async copy error/i)

    // Missing ETag on multipart explains ExposeHeaders requirement cleanly
    const noEtagTransport = createInMemoryS3Transport(new Map(), { omitEtagOnMultipart: true }).transport
    const strictAdapter = createS3Adapter(s3Cfg, noEtagTransport, { multipartThresholdBytes: 10 })
    await expect(strictAdapter.putRaw('big.bin', new Blob([new Uint8Array(50)]))).rejects.toThrow(/Expose ETag/i)
  })

  test('WebDAV adapter sends UTF-8 Basic auth, disables relay with auth, COPYs with 405 fallback, and invalidates dirs on 409', async () => {
    const davCfg: WebDavBackendConfig = {
      id: 'dav-test',
      kind: 'webdav',
      name: 'Mock WebDAV',
      baseUrl: 'https://dav.example.com/files',
      authType: 'basic',
      username: 'alice',
      password: 'päss-🔑',
      prefix: 'Drive',
      encrypted: true,
      mirror: false,
      createdAt: 1,
      updatedAt: 1,
    }

    const dirs = new Set<string>(['files', 'files/Drive'])
    const files = new Map<string, Uint8Array>()
    const seenMethods: string[] = []
    const relayFlags: Array<boolean | undefined> = []
    let rejectCopy405 = false

    const transport: HttpTransport = {
      request: async (urlStr, init = {}) => {
        const method = (init.method ?? 'GET').toUpperCase()
        seenMethods.push(method)
        relayFlags.push(init.allowRelay)
        const headers = new Headers(init.headers)
        const auth = headers.get('Authorization')
        expect(auth?.startsWith('Basic ')).toBe(true)

        const url = new URL(urlStr)
        const rel = url.pathname.replace(/^\/+|\/+$/g, '')

        if (method === 'PROPFIND') {
          return { response: new Response('<multistatus/>', { status: 207 }), via: 'direct' }
        }
        if (method === 'MKCOL') {
          dirs.add(rel)
          return { response: new Response(null, { status: 201 }), via: 'direct' }
        }
        if (method === 'PUT') {
          if (headers.get('If-None-Match') === '*' && files.has(rel)) {
            return { response: new Response(null, { status: 412 }), via: 'direct' }
          }
          const parent = rel.split('/').slice(0, -1).join('/')
          if (parent && !dirs.has(parent)) {
            return { response: new Response('Conflict missing parent', { status: 409 }), via: 'direct' }
          }
          const bytes = new Uint8Array(await new Blob([init.body as BlobPart]).arrayBuffer())
          files.set(rel, bytes)
          return { response: new Response(null, { status: 201 }), via: 'direct' }
        }
        if (method === 'GET') {
          const data = files.get(rel)
          if (!data) return { response: new Response(null, { status: 404 }), via: 'direct' }
          const range = headers.get('Range')
          if (range) {
            const m = /^bytes=(\d+)-(\d+)$/.exec(range)
            if (m) {
              const s = Number(m[1])
              const e = Math.min(data.byteLength - 1, Number(m[2]))
              return {
                response: new Response(data.slice(s, e + 1), {
                  status: 206,
                  headers: { 'Content-Range': `bytes ${s}-${e}/${data.byteLength}` },
                }),
                via: 'direct',
              }
            }
          }
          return { response: new Response(new Uint8Array(data), { status: 200 }), via: 'direct' }
        }
        if (method === 'COPY') {
          if (rejectCopy405) return { response: new Response(null, { status: 405 }), via: 'direct' }
          const destPath = new URL(headers.get('Destination')!).pathname.replace(/^\/+|\/+$/g, '')
          const existing = files.get(rel)
          if (!existing) return { response: new Response(null, { status: 404 }), via: 'direct' }
          if (headers.get('Overwrite') === 'F' && files.has(destPath)) {
            return { response: new Response(null, { status: 412 }), via: 'direct' }
          }
          files.set(destPath, existing.slice())
          return { response: new Response(null, { status: 204 }), via: 'direct' }
        }
        if (method === 'DELETE') {
          files.delete(rel)
          return { response: new Response(null, { status: 204 }), via: 'direct' }
        }
        return { response: new Response(null, { status: 405 }), via: 'direct' }
      },
    }

    const adapter = createWebDavAdapter(davCfg, transport)
    const testRes = await adapter.testConnection()
    expect(testRes.ok).toBe(true)
    expect(testRes.canWrite).toBe(true)

    const bytes = new TextEncoder().encode('hello webdav world')
    await adapter.putRaw('2026/Trips/note.txt', new Blob([bytes]), { contentType: 'text/plain', createOnly: true })
    expect(files.has('files/Drive/2026/Trips/note.txt')).toBe(true)
    await expect(
      adapter.putRaw('2026/Trips/note.txt', new Blob([bytes]), { createOnly: true }),
    ).rejects.toSatisfy((err: unknown) => isObjectExistsError(err))

    // Remove server dir behind adapter's back -> 409 triggers MKCOL invalidation and retry
    dirs.delete('files/Drive/2026/Trips')
    await adapter.putRaw('2026/Trips/note2.txt', new Blob([bytes]))
    expect(files.has('files/Drive/2026/Trips/note2.txt')).toBe(true)

    const readable = await adapter.getRaw('2026/Trips/note.txt')
    expect(readable.size).toBe(bytes.byteLength)
    expect(new TextDecoder().decode(await readable.slice(6, 12).arrayBuffer())).toBe('webdav')

    await adapter.copyRaw?.('2026/Trips/note.txt', '2026/Done/renamed.txt', { createOnly: true })
    await expect(
      adapter.copyRaw?.('2026/Trips/note.txt', '2026/Done/renamed.txt', { createOnly: true }),
    ).rejects.toSatisfy((err: unknown) => isObjectExistsError(err))
    expect(await adapter.exists('2026/Trips/note.txt')).toBe(true)
    expect(await adapter.exists('2026/Done/renamed.txt')).toBe(true)

    // Test COPY 405 fallback (GET -> PUT)
    rejectCopy405 = true
    await adapter.copyRaw?.('2026/Done/renamed.txt', '2026/Final/copied.txt', { createOnly: true })
    expect(new TextDecoder().decode(await (await adapter.getRaw('2026/Final/copied.txt')).arrayBuffer())).toBe('hello webdav world')
    expect(seenMethods).toContain('MKCOL')
    expect(relayFlags.every((flag) => flag === false)).toBe(true)
  })

  test('Local Folder adapter reads, writes, copies, preserves pre-existing files on abort, and respects account scope', async () => {
    const cfg: LocalFolderBackendConfig = {
      id: 'local-1',
      kind: 'local',
      name: 'Local Test',
      folderName: 'MyDir',
      encrypted: false,
      mirror: false,
      createdAt: 1,
      updatedAt: 1,
    }
    const handleStore = createMemoryLocalHandleStore()
    const adapter = createExternalAdapter(cfg, {
      transport: { request: async () => ({ response: new Response(), via: 'direct' }) },
      handleStore,
      localHandleKey: 'alice\0local-1',
    })

    // Missing handle
    await expect(adapter.exists('a.txt')).rejects.toMatchObject({ code: 'local-disconnected' })

    // Denied permission
    const deniedRoot: MemoryFsDir = { kind: 'dir', name: 'MyDir', dirs: new Map(), files: new Map() }
    await handleStore.set('alice\0local-1', makeMemFsHandle(deniedRoot, 'denied'))
    await expect(adapter.testConnection()).resolves.toMatchObject({ ok: false })
    await expect(adapter.putRaw('a.txt', new Blob(['x']))).rejects.toMatchObject({ code: 'local-permission-denied' })

    // Granted permission + staged override handle
    const rootNode: MemoryFsDir = { kind: 'dir', name: 'MyDir', dirs: new Map(), files: new Map() }
    const directAdapter = createLocalFolderAdapter(cfg, handleStore, {
      handleKey: 'alice\0local-1',
      overrideHandle: makeMemFsHandle(rootNode, 'granted'),
    })
    expect((await directAdapter.testConnection()).ok).toBe(true)

    await handleStore.set('alice\0local-1', makeMemFsHandle(rootNode, 'granted'))
    await adapter.putRaw('Photos/2026/pic.txt', new Blob(['local picture bytes']), { createOnly: true })
    await expect(
      adapter.putRaw('Photos/2026/pic.txt', new Blob(['overwrite']), { createOnly: true }),
    ).rejects.toSatisfy((err: unknown) => isObjectExistsError(err))

    // Failed overwrite must NOT delete pre-existing file
    const abortCtrl = new AbortController()
    abortCtrl.abort(new DOMException('Cancelled', 'AbortError'))
    await expect(
      adapter.putRaw('Photos/2026/pic.txt', new Blob(['new']), { signal: abortCtrl.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(await adapter.exists('Photos/2026/pic.txt')).toBe(true)

    const got = await adapter.getRaw('Photos/2026/pic.txt')
    expect(new TextDecoder().decode(await got.slice(6, 13).arrayBuffer())).toBe('picture')

    await adapter.copyRaw?.('Photos/2026/pic.txt', 'Archive/pic2.txt', { createOnly: true })
    expect(await adapter.exists('Photos/2026/pic.txt')).toBe(true)
    expect(await adapter.exists('Archive/pic2.txt')).toBe(true)

    await adapter.deleteRaw('Archive/pic2.txt')
    expect(await adapter.exists('Archive/pic2.txt')).toBe(false)
  })

  test('ranged HTTP readable enforces 256 MiB un-ranged buffer cap and Content-Range start check', async () => {
    const oversized = await createRangedHttpReadable({
      expectedSize: MAX_BUFFERED_ADAPTER_BYTES + 1,
      fetchRange: async () => new Response('ignored', {
        status: 200,
        headers: { 'Content-Length': String(MAX_BUFFERED_ADAPTER_BYTES + 1) },
      }),
    })
    await expect(oversized.slice(10, 20).arrayBuffer()).rejects.toThrow(/buffer limit/i)

    const badOffset = await createRangedHttpReadable({
      expectedSize: 100,
      fetchRange: async () => new Response(new Uint8Array(10), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-9/100' },
      }),
    })
    await expect(badOffset.slice(20, 30).arrayBuffer()).rejects.toThrow(/unexpected Content-Range/i)
  })
})
