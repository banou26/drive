import { describe, expect, test } from 'vite-plus/test'

import { createMemoryLocalHandleStore, type LocalDirectoryHandle, type LocalFileHandle } from '../../src/drive/adapters'
import { createMockBackendWithControls } from '../../src/drive/mock-backend'
import { createDriveStore } from '../../src/drive/store'
import { createUploadQueue } from '../../src/drive/upload-queue'
import type { DriveBackend, DriveFileEntry } from '../../src/drive/types'

type MemDir = { name: string, dirs: Map<string, MemDir>, files: Map<string, Uint8Array> }

const makeMemHandle = (node: MemDir, failWrite = false): LocalDirectoryHandle => ({
  kind: 'directory',
  name: node.name,
  queryPermission: async () => 'granted',
  requestPermission: async () => 'granted',
  getDirectoryHandle: async (name, opts) => {
    let sub = node.dirs.get(name)
    if (!sub) {
      if (!opts?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
      sub = { name, dirs: new Map(), files: new Map() }
      node.dirs.set(name, sub)
    }
    return makeMemHandle(sub, failWrite)
  },
  getFileHandle: async (name, opts): Promise<LocalFileHandle> => {
    if (!node.files.has(name) && !opts?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
    return {
      kind: 'file',
      name,
      getFile: async () => {
        const b = node.files.get(name)
        if (!b) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
        return new File([new Uint8Array(b)], name)
      },
      createWritable: async () => {
        if (failWrite) throw new Error('Mirror disk offline')
        const chunks: Uint8Array[] = []
        return {
          write: async (c) => {
            if (c instanceof Blob) chunks.push(new Uint8Array(await c.arrayBuffer()))
            else chunks.push(new Uint8Array(c))
          },
          close: async () => {
            const total = chunks.reduce((n, b) => n + b.byteLength, 0)
            const out = new Uint8Array(total)
            let off = 0
            for (const b of chunks) {
              out.set(b, off)
              off += b.byteLength
            }
            node.files.set(name, out)
          },
          abort: async () => { chunks.length = 0 },
        }
      },
    }
  },
  removeEntry: async (name) => {
    node.files.delete(name)
    node.dirs.delete(name)
  },
})

const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 30))

describe('upload-queue', () => {
  test('uploads multiple files and micro-batches index writes instead of writing once per file', async () => {
    const { backend } = createMockBackendWithControls()
    let indexWrites = 0
    const origWrite = backend.writeIndex
    const spyBackend: DriveBackend = {
      ...backend,
      writeIndex: async (bytes, ifUpdatedAt) => {
        indexWrites++
        return origWrite(bytes, ifUpdatedAt)
      },
    }

    const store = createDriveStore(spyBackend)
    await store.init()
    const queue = createUploadQueue(spyBackend, store)

    const files = Array.from({ length: 7 }, (_, i) => new File([`content-${i}`], `file-${i}.txt`, { type: 'text/plain' }))
    queue.enqueueFiles(files, null)

    await flushAsync()
    await queue.flush()

    expect(queue.getSnapshot().items.every((item) => item.status === 'done')).toBe(true)
    expect(Object.keys(store.getSnapshot().index.entries)).toHaveLength(7)
    // 7 files batched at 5 + 2 yields 2 index commits instead of 7
    expect(indexWrites).toBeLessThanOrEqual(3)
    store.destroy()
  })

  test('creates nested folders for relative paths and skips OS junk files', async () => {
    const { backend } = createMockBackendWithControls()
    const store = createDriveStore(backend)
    await store.init()
    const queue = createUploadQueue(backend, store)

    await queue.enqueueRelativeFiles([
      { file: new File(['junk'], '.DS_Store'), relativePath: 'Photos/.DS_Store' },
      { file: new File(['pic'], 'day1.png', { type: 'image/png' }), relativePath: 'Photos/2026/day1.png' },
      { file: new File(['pic2'], 'day2.png', { type: 'image/png' }), relativePath: 'Photos/2026/day2.png' },
    ], null)

    await flushAsync()
    await queue.flush()

    const entries = Object.values(store.getSnapshot().index.entries)
    const folders = entries.filter((e) => e.kind === 'folder')
    const files = entries.filter((e) => e.kind === 'file')
    expect(folders.map((f) => f.name).sort()).toEqual(['2026', 'Photos'])
    expect(files.map((f) => f.name).sort()).toEqual(['day1.png', 'day2.png'])
    const folder2026 = folders.find((f) => f.name === '2026')
    expect(files.every((f) => f.parentId === folder2026?.id)).toBe(true)
    store.destroy()
  })

  test('pauses remaining queued uploads on hourly rate limit and resumes cleanly', async () => {
    const { backend } = createMockBackendWithControls()
    let failHourly = true
    const limitedBackend: DriveBackend = {
      ...backend,
      putObject: async (data, opts) => {
        if (failHourly) {
          throw Object.assign(new Error('storage: too many objects stored this hour, try again later'), {
            code: 'too-many',
          })
        }
        return backend.putObject(data, opts)
      },
    }

    const store = createDriveStore(limitedBackend)
    await store.init()
    const queue = createUploadQueue(limitedBackend, store)

    queue.enqueueFiles([new File(['abc'], 'a.txt'), new File(['def'], 'b.txt')], null)
    await flushAsync()

    expect(queue.getSnapshot().pausedReason).toBe('rate-limit')
    expect(queue.getSnapshot().items.every((item) => item.status === 'queued')).toBe(true)

    failHourly = false
    queue.resume()
    await flushAsync()
    await queue.flush()

    expect(queue.getSnapshot().pausedReason).toBeNull()
    expect(queue.getSnapshot().items.every((item) => item.status === 'done')).toBe(true)
    expect(Object.keys(store.getSnapshot().index.entries)).toHaveLength(2)
    store.destroy()
  })

  test('retry re-commits pending uploaded attachment without re-uploading, and clearFinished cleans up', async () => {
    const { backend } = createMockBackendWithControls()
    let putCount = 0
    let deletedUrl: string | null = null
    let failWrite = true
    const origWrite = backend.writeIndex
    const origDelete = backend.deleteObject
    const spyBackend: DriveBackend = {
      ...backend,
      putObject: async (data, opts) => {
        putCount++
        return backend.putObject(data, opts)
      },
      writeIndex: async (bytes, ifUpdatedAt) => {
        if (failWrite) throw new Error('temporary index lock')
        return origWrite(bytes, ifUpdatedAt)
      },
      deleteObject: async (url) => {
        deletedUrl = url
        return origDelete(url)
      },
    }

    const store = createDriveStore(spyBackend)
    await store.init()
    const queue = createUploadQueue(spyBackend, store)

    queue.enqueueFiles([new File(['once'], 'once.txt')], null)
    await flushAsync()
    await queue.flush()

    expect(putCount).toBe(1)
    expect(queue.getSnapshot().items[0]?.status).toBe('error')

    // Retry re-commits without uploading again
    failWrite = false
    queue.retryItem(queue.getSnapshot().items[0]!.id)
    await flushAsync()
    await queue.flush()
    expect(putCount).toBe(1)
    expect(queue.getSnapshot().items[0]?.status).toBe('done')
    expect(Object.keys(store.getSnapshot().index.entries)).toHaveLength(1)

    // Failing commit followed by clearFinished deletes orphaned CDN object
    failWrite = true
    queue.enqueueFiles([new File(['discarded'], 'discarded.txt')], null)
    await flushAsync()
    await queue.flush()
    expect(putCount).toBe(2)
    queue.clearFinished()
    await flushAsync()
    expect(deletedUrl).not.toBeNull()
    store.destroy()
  })

  test('trims relative folder segments consistently with ensureFolderPaths', async () => {
    const { backend } = createMockBackendWithControls()
    const store = createDriveStore(backend)
    await store.init()
    const queue = createUploadQueue(backend, store)

    await queue.enqueueRelativeFiles([
      { file: new File(['pic'], 'pic.txt'), relativePath: ' Photos /pic.txt' },
    ], null)
    await flushAsync()
    await queue.flush()

    const entries = Object.values(store.getSnapshot().index.entries)
    const folder = entries.find((e) => e.kind === 'folder' && e.name === 'Photos')
    const file = entries.find((e) => e.kind === 'file' && e.name === 'pic.txt')
    expect(folder).toBeDefined()
    expect(file?.parentId).toBe(folder?.id)
    store.destroy()
  })

  test('distinguishes object cap via quota and auto-resumes rate-limit pause', async () => {
    const controls = createMockBackendWithControls()
    const failCode = true
    const cappedBackend: DriveBackend = {
      ...controls.backend,
      quota: async () => ({
        usedBytes: 1000,
        limitBytes: 1_000_000,
        remaining: 999_000,
        objects: 10_000,
        maxObjects: 10_000,
      }),
      putObject: async (data, opts) => {
        if (failCode) throw Object.assign(new Error('storage: limit'), { code: 'too-many' })
        return controls.backend.putObject(data, opts)
      },
    }

    const store = createDriveStore(cappedBackend)
    await store.init()
    const queue = createUploadQueue(cappedBackend, store)
    queue.enqueueFiles([new File(['cap'], 'cap.txt')], null)
    await flushAsync()
    expect(queue.getSnapshot().pausedReason).toBe('object-cap')
    store.destroy()

    // Rate-limit pauses and auto-resumes after configurable delay
    let failRate = true
    const rateBackend: DriveBackend = {
      ...controls.backend,
      putObject: async (data, opts) => {
        if (failRate) {
          throw Object.assign(new Error('storage: too many objects stored this hour, try again later'), {
            code: 'too-many',
          })
        }
        return controls.backend.putObject(data, opts)
      },
    }
    const store2 = createDriveStore(rateBackend)
    await store2.init()
    const queue2 = (createUploadQueue as unknown as (
      b: DriveBackend,
      s: typeof store2,
      o?: { rateLimitRetryMs?: number },
    ) => ReturnType<typeof createUploadQueue>)(rateBackend, store2, { rateLimitRetryMs: 40 })

    queue2.enqueueFiles([new File(['retry'], 'retry.txt')], null)
    await flushAsync()
    expect(queue2.getSnapshot().pausedReason).toBe('rate-limit')
    failRate = false
    await new Promise((r) => setTimeout(r, 80))
    await queue2.flush()
    expect(queue2.getSnapshot().items[0]?.status).toBe('done')
    store2.destroy()
  })

  test('clearFinished does not delete an uploaded object if the index already references it', async () => {
    const controls = createMockBackendWithControls()
    let dropAck = true
    const deletedUrls: string[] = []
    const origWrite = controls.backend.writeIndex
    const origDelete = controls.backend.deleteObject
    const spyBackend: DriveBackend = {
      ...controls.backend,
      writeIndex: async (bytes, ifUpdatedAt) => {
        const res = await origWrite(bytes, ifUpdatedAt)
        if (dropAck) throw new Error('network dropped after write')
        return res
      },
      deleteObject: async (url) => {
        deletedUrls.push(url)
        return origDelete(url)
      },
    }

    const store = createDriveStore(spyBackend)
    await store.init()
    const queue = createUploadQueue(spyBackend, store)

    queue.enqueueFiles([new File(['saved-anyway'], 'saved.txt')], null)
    await flushAsync()
    await queue.flush()

    // Write landed remotely before ack threw, so item is 'error' with pendingAttachment
    expect(queue.getSnapshot().items[0]?.status).toBe('error')
    dropAck = false

    queue.clearFinished()
    await flushAsync()

    expect(deletedUrls).toEqual([])
    const objects = await controls.backend.listObjects()
    expect(objects).toHaveLength(1)
    store.destroy()
  })

  test('deduplicates concurrent plaintext uploads, mirrors uploads, and records mirror errors without blocking primary commit', async () => {
    const controls = createMockBackendWithControls()
    const handleStore = createMemoryLocalHandleStore()
    const primaryDir: MemDir = { name: 'Plain', dirs: new Map(), files: new Map() }
    const brokenMirrorDir: MemDir = { name: 'BrokenMirror', dirs: new Map(), files: new Map() }
    await handleStore.set('plain-ext', makeMemHandle(primaryDir))
    await handleStore.set('broken-mirror', makeMemHandle(brokenMirrorDir, true))

    const store = createDriveStore(controls.backend, { handleStore })
    await store.init()

    await store.addBackend({
      id: 'plain-ext',
      kind: 'local',
      name: 'Plain Drive',
      folderName: 'Plain',
      encrypted: false,
      mirror: false,
      createdAt: 1,
      updatedAt: 1,
    }, { setAsPrimary: true })

    await store.addBackend({
      id: 'broken-mirror',
      kind: 'local',
      name: 'Broken Mirror',
      folderName: 'BrokenMirror',
      encrypted: true,
      mirror: true,
      createdAt: 2,
      updatedAt: 2,
    })

    // Also mirror to FKN Storage to confirm healthy mirror commits alongside broken mirror error recording
    await store.setBackendMirror('fkn', true)

    const queue = createUploadQueue(controls.backend, store)
    queue.enqueueFiles([
      new File(['first-dup'], 'dup.txt', { type: 'text/plain' }),
      new File(['second-dup'], 'dup.txt', { type: 'text/plain' }),
    ], null)

    await flushAsync()
    await queue.flush()

    expect(queue.getSnapshot().items.every((i) => i.status === 'done')).toBe(true)
    const files = Object.values(store.getSnapshot().index.entries) as DriveFileEntry[]
    expect(files).toHaveLength(2)

    // Both duplicate filenames stored at distinct plaintext paths rather than overwriting each other
    expect(Array.from(primaryDir.files.keys()).sort()).toEqual(['dup (1).txt', 'dup.txt'])
    expect(new TextDecoder().decode(primaryDir.files.get('dup.txt'))).toBe('first-dup')
    expect(new TextDecoder().decode(primaryDir.files.get('dup (1).txt'))).toBe('second-dup')

    // Replicas record healthy FKN mirror and error status for broken mirror
    const fknReplicaCount = files.filter((f) => f.replicas?.some((r) => r.backendId === 'fkn' && r.status === 'ready')).length
    const brokenErrorCount = files.filter((f) => f.replicas?.some((r) => r.backendId === 'broken-mirror' && r.status === 'error')).length
    expect(fknReplicaCount).toBe(2)
    expect(brokenErrorCount).toBe(2)

    store.destroy()
  })
})
