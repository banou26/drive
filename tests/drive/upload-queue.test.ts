import { describe, expect, test } from 'vite-plus/test'

import { createMockBackendWithControls } from '../../src/drive/mock-backend'
import { createDriveStore } from '../../src/drive/store'
import { createUploadQueue } from '../../src/drive/upload-queue'
import type { DriveBackend } from '../../src/drive/types'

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
})
