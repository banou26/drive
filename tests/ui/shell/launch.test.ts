import type { Picked } from '../../../src/transfer/uploads'

import { describe, expect, test, vi } from 'vite-plus/test'

import { attachLaunchQueue, receiveLaunchedFiles } from '../../../src/ui/shell/launch'

const fileHandle = (name: string, bytes = 'data'): FileSystemFileHandle => {
  const file = new File([bytes], name)
  return {
    kind: 'file',
    name,
    getFile: async () => file,
  } as FileSystemFileHandle
}

const dirHandle = (name: string, entries: readonly FileSystemHandle[]): FileSystemDirectoryHandle =>
  ({
    kind: 'directory',
    name,
    async *values() {
      for (const entry of entries) yield entry
    },
  }) as unknown as FileSystemDirectoryHandle

const fakeQueue = (initial: LaunchParams[] = []) => {
  let consumer: ((params: LaunchParams) => void) | null = null
  const pending = [...initial]
  let calls = 0
  const queue: LaunchQueue = {
    setConsumer(next) {
      calls++
      consumer = next
      for (const item of pending.splice(0)) next(item)
    },
  }
  return {
    queue,
    calls: () => calls,
    deliver: (params: LaunchParams) => consumer?.(params),
  }
}

describe('attachLaunchQueue', () => {
  test('delivers synchronously queued launches on first attach and skips empty launches', () => {
    const first = fileHandle('a.jpg')
    const second = fileHandle('b.jpg')
    const fake = fakeQueue([{ files: [] }, { files: [first] }, {}])
    const received: FileSystemHandle[][] = []

    const detach = attachLaunchQueue(fake.queue, files => received.push([...files]))
    expect(fake.calls()).toBe(1)
    expect(received).toEqual([[first]])

    fake.deliver({ files: [] })
    fake.deliver({ files: [second] })
    expect(received).toEqual([[first], [second]])
    detach()
  })

  test('delivers launches arriving asynchronously after setConsumer', async () => {
    const handle = fileHandle('async.png')
    let consumer: ((params: LaunchParams) => void) | null = null
    const queue: LaunchQueue = {
      setConsumer(next) {
        consumer = next
        queueMicrotask(() => consumer?.({ files: [handle] }))
      },
    }
    const received: FileSystemHandle[][] = []
    attachLaunchQueue(queue, files => received.push([...files]))
    expect(received).toEqual([])
    await Promise.resolve()
    expect(received).toEqual([[handle]])
  })

  test('buffers files received while detached and drains them in order on re-attach without calling setConsumer again', () => {
    const a = fileHandle('a.jpg')
    const b = fileHandle('b.jpg')
    const c = fileHandle('c.jpg')
    const fake = fakeQueue()
    const firstBatch: FileSystemHandle[][] = []
    const detachFirst = attachLaunchQueue(fake.queue, files => firstBatch.push([...files]))
    detachFirst()

    // A stale detach from an earlier consumer must not wipe a new listener later.
    fake.deliver({ files: [a] })
    fake.deliver({ files: [b, c] })
    expect(firstBatch).toEqual([])

    const secondBatch: FileSystemHandle[][] = []
    const detachSecond = attachLaunchQueue(fake.queue, files => secondBatch.push([...files]))
    detachFirst()
    expect(fake.calls()).toBe(1)
    expect(secondBatch).toEqual([[a], [b, c]])

    const d = fileHandle('d.jpg')
    fake.deliver({ files: [d] })
    expect(secondBatch).toEqual([[a], [b, c], [d]])
    detachSecond()
  })

  test('catches synchronous setConsumer errors cleanly', () => {
    const queue: LaunchQueue = {
      setConsumer() {
        throw new Error('blocked')
      },
    }
    const received = vi.fn()
    const detach = attachLaunchQueue(queue, received)
    expect(() => detach()).not.toThrow()
    expect(received).not.toHaveBeenCalled()
  })

  test('keeps separate LaunchQueue objects isolated', () => {
    const first = fileHandle('one.jpg')
    const second = fileHandle('two.jpg')
    const q1 = fakeQueue([{ files: [first] }])
    const q2 = fakeQueue([{ files: [second] }])
    const r1: FileSystemHandle[][] = []
    const r2: FileSystemHandle[][] = []

    attachLaunchQueue(q1.queue, files => r1.push([...files]))
    attachLaunchQueue(q2.queue, files => r2.push([...files]))
    expect(q1.calls()).toBe(1)
    expect(q2.calls()).toBe(1)
    expect(r1).toEqual([[first]])
    expect(r2).toEqual([[second]])
  })
})

describe('receiveLaunchedFiles', () => {
  test.for(['/photos', '/albums', '/albums/1', '/files', '/files/f1', '/shared', '/trash', '/storage'])(
    'on site photos, route %s uploads flat into Photos with parentId null',
    async location => {
      const a = fileHandle('one.jpg')
      const b = fileHandle('two.mp4')
      const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
      const handled = await receiveLaunchedFiles([a, b], { site: 'photos', location, folderId: 'folder-9', add })
      expect(handled).toBe(true)
      expect(add).toHaveBeenCalledTimes(1)
      const [picked, parentId] = add.mock.calls[0]!
      expect(parentId).toBeNull()
      expect(picked.map(item => [item.file.name, item.path, item.handle])).toEqual([
        ['one.jpg', ['Photos'], a],
        ['two.mp4', ['Photos'], b],
      ])
    },
  )

  test('on site drive, /photos and /albums go flat into Photos while /files uses folderId', async () => {
    const handle = fileHandle('pic.png')
    const addPhotos = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/photos', folderId: 'f1', add: addPhotos })
    expect(addPhotos.mock.calls[0]![1]).toBeNull()
    expect(addPhotos.mock.calls[0]![0][0]?.path).toEqual(['Photos'])

    const addAlbums = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/albums/abc', folderId: 'f1', add: addAlbums })
    expect(addAlbums.mock.calls[0]![1]).toBeNull()
    expect(addAlbums.mock.calls[0]![0][0]?.path).toEqual(['Photos'])

    const addFiles = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/files/f1', folderId: 'f1', add: addFiles })
    expect(addFiles.mock.calls[0]![1]).toBe('f1')
    expect(addFiles.mock.calls[0]![0][0]?.path).toEqual([])
  })

  test('walks directory handles and preserves file handles inside them', async () => {
    const nested = fileHandle('inside.jpg')
    const folder = dirHandle('Trip', [nested])
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([folder], { site: 'drive', location: '/files', folderId: null, add })
    const [picked] = add.mock.calls[0]!
    expect(picked.map(item => [item.file.name, item.path, item.handle])).toEqual([
      ['inside.jpg', ['Trip'], nested],
    ])
  })

  test('ignores empty file lists and empty directories', async () => {
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    expect(await receiveLaunchedFiles([], { site: 'photos', location: '/photos', folderId: null, add })).toBe(false)
    expect(await receiveLaunchedFiles([dirHandle('Empty', [])], { site: 'photos', location: '/photos', folderId: null, add })).toBe(false)
    expect(add).not.toHaveBeenCalled()
  })
})
