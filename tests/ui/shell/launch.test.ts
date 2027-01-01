import type { Platform } from '../../../src/platform/port'
import type { Picked } from '../../../src/transfer/uploads'

import { describe, expect, test, vi } from 'vite-plus/test'

import { watchPendingLaunch } from '../../../src/ui/shell/launch-queue'
import { askBackgroundForLaunch, attachLaunchQueue, receiveLaunchedFiles } from '../../../src/ui/shell/launch'

const fileHandle = (name: string, bytes = 'data', type = ''): FileSystemFileHandle => {
  const file = new File([bytes], name, type ? { type } : undefined)
  return {
    kind: 'file',
    name,
    getFile: async () => file,
  } as FileSystemFileHandle
}

const failingHandle = (name: string, message = 'unreadable'): FileSystemFileHandle => ({
  kind: 'file',
  name,
  getFile: async () => {
    throw new Error(message)
  },
} as unknown as FileSystemFileHandle)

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

const fakeBackground = (overrides: Partial<Platform['background']> = {}): Platform['background'] => ({
  supported: () => true,
  running: async () => false,
  start: async () => 'granted',
  stop: async () => {},
  ...overrides,
})

describe('attachLaunchQueue and watchPendingLaunch', () => {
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

  test('watchPendingLaunch buffers non-empty launches, ignores empty launches, and drains on attach', () => {
    const first = fileHandle('share-1.jpg')
    const second = fileHandle('share-2.jpg')
    const fake = fakeQueue([{ files: [] }])
    const onPending = vi.fn()
    const stop = watchPendingLaunch(fake.queue, onPending)
    expect(fake.calls()).toBe(1)
    expect(onPending).not.toHaveBeenCalled()

    fake.deliver({ files: [] })
    expect(onPending).not.toHaveBeenCalled()

    fake.deliver({ files: [first] })
    fake.deliver({ files: [second] })
    expect(onPending).toHaveBeenCalledTimes(2)

    const received: FileSystemHandle[][] = []
    attachLaunchQueue(fake.queue, files => received.push([...files]))
    expect(fake.calls()).toBe(1)
    expect(received).toEqual([[first], [second]])

    stop()
    fake.deliver({ files: [fileHandle('after.jpg')] })
    expect(onPending).toHaveBeenCalledTimes(2)
  })

  test('watchPendingLaunch fires synchronously when files are already queued', () => {
    const queued = fileHandle('queued.jpg')
    const fake = fakeQueue([{ files: [queued] }])
    const onPending = vi.fn()
    const stop = watchPendingLaunch(fake.queue, onPending)
    expect(onPending).toHaveBeenCalledTimes(1)
    stop()

    const received: FileSystemHandle[][] = []
    attachLaunchQueue(fake.queue, files => received.push([...files]))
    expect(received).toEqual([[queued]])
  })

  test('watchPendingLaunch stops notifying after cleanup', () => {
    const fake = fakeQueue()
    const onPending = vi.fn()
    const stop = watchPendingLaunch(fake.queue, onPending)
    stop()
    fake.deliver({ files: [fileHandle('later.jpg')] })
    expect(onPending).not.toHaveBeenCalled()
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

describe('askBackgroundForLaunch', () => {
  test('asks once with the reason when supported and not running', async () => {
    const start = vi.fn(async () => 'granted' as const)
    const background = fakeBackground({ start })
    await askBackgroundForLaunch(background, false, 'Keep uploading when this tab closes')
    await askBackgroundForLaunch(background, false, 'Keep uploading when this tab closes')
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith('Keep uploading when this tab closes')
  })

  test('skips when a service page is needed, unsupported, or already running', async () => {
    const needsTabStart = vi.fn(async () => 'granted' as const)
    await askBackgroundForLaunch(fakeBackground({ start: needsTabStart }), true, 'reason')
    expect(needsTabStart).not.toHaveBeenCalled()

    const unsupportedStart = vi.fn(async () => 'granted' as const)
    await askBackgroundForLaunch(fakeBackground({ supported: () => false, start: unsupportedStart }), false, 'reason')
    expect(unsupportedStart).not.toHaveBeenCalled()

    const runningStart = vi.fn(async () => 'granted' as const)
    await askBackgroundForLaunch(fakeBackground({ running: async () => true, start: runningStart }), false, 'reason')
    expect(runningStart).not.toHaveBeenCalled()
  })

  test('swallows refusals and errors without throwing', async () => {
    for (const start of [
      async () => 'denied' as const,
      async () => 'gesture-required' as const,
      async () => {
        throw new Error('extension unavailable')
      },
    ]) {
      await expect(askBackgroundForLaunch(fakeBackground({ start }), false, 'reason')).resolves.toBeUndefined()
    }
  })
})

describe('receiveLaunchedFiles', () => {
  test.for(['/photos', '/albums', '/albums/1', '/files', '/files/f1', '/shared', '/trash', '/storage'])(
    'on site photos, route %s uploads media flat into Photos with parentId null and navigates to /photos',
    async location => {
      const a = fileHandle('one.jpg', 'a', 'image/jpeg')
      const b = fileHandle('two.mp4', 'b', 'video/mp4')
      const order: string[] = []
      const navigate = vi.fn(() => order.push('navigate'))
      const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {
        order.push('add')
      })
      const result = await receiveLaunchedFiles([a, b], { site: 'photos', location, folderId: 'folder-9', navigate, add })
      expect(result).toEqual({ added: 2, failed: 0 })
      expect(add).toHaveBeenCalledTimes(1)
      if (location === '/photos') expect(navigate).not.toHaveBeenCalled()
      else {
        expect(navigate).toHaveBeenCalledWith('/photos')
        expect(order).toEqual(['navigate', 'add'])
      }
      const [picked, parentId] = add.mock.calls[0]!
      expect(parentId).toBeNull()
      expect(picked.map(item => [item.file.name, item.path, item.handle])).toEqual([
        ['one.jpg', ['Photos'], a],
        ['two.mp4', ['Photos'], b],
      ])
    },
  )

  test('on Drive /photos or /albums, PDF goes to root and navigates to /files before add', async () => {
    const pdf = fileHandle('report.pdf', 'pdf', 'application/pdf')
    for (const location of ['/photos', '/albums/abc']) {
      const order: string[] = []
      const navigate = vi.fn(() => order.push('navigate'))
      const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {
        order.push('add')
      })
      const result = await receiveLaunchedFiles([pdf], { site: 'drive', location, folderId: 'f1', navigate, add })
      expect(result).toEqual({ added: 1, failed: 0 })
      expect(order).toEqual(['navigate', 'add'])
      expect(navigate).toHaveBeenCalledWith('/files')
      expect(add.mock.calls[0]![1]).toBeNull()
      expect(add.mock.calls[0]![0][0]?.path).toEqual([])
    }
  })

  test('mixed photo and PDF on Photos sends only media to Photos and navigates to /photos', async () => {
    const photo = fileHandle('pic.png', 'img', 'image/png')
    const pdf = fileHandle('doc.pdf', 'pdf', 'application/pdf')
    const navigate = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    const result = await receiveLaunchedFiles([photo, pdf], { site: 'photos', location: '/albums', folderId: null, navigate, add })
    expect(result).toEqual({ added: 2, failed: 0 })
    expect(navigate).toHaveBeenCalledWith('/photos')
    expect(add.mock.calls[0]![1]).toBeNull()
    expect(add.mock.calls[0]![0].map(item => [item.file.name, item.path])).toEqual([
      ['pic.png', ['Photos']],
      ['doc.pdf', []],
    ])
  })

  test('clears search query to close an open viewer even on the destination route', async () => {
    const photo = fileHandle('pic.png', 'img', 'image/png')
    const navigatePhotos = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([photo], { site: 'photos', location: '/photos', search: '?item=abc', folderId: null, navigate: navigatePhotos, add })
    expect(navigatePhotos).toHaveBeenCalledWith('/photos')

    const navigateFolder = vi.fn()
    await receiveLaunchedFiles([photo], { site: 'drive', location: '/files/folder-1', search: '?item=xyz', folderId: 'folder-1', navigate: navigateFolder, add })
    expect(navigateFolder).toHaveBeenCalledWith('/files/folder-1')
  })

  test('on site drive, /photos and /albums go flat into Photos while /files and /storage navigate appropriately', async () => {
    const handle = fileHandle('pic.png', 'img', 'image/png')
    const navPhotos = vi.fn()
    const addPhotos = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/photos', folderId: 'f1', navigate: navPhotos, add: addPhotos })
    expect(navPhotos).not.toHaveBeenCalled()
    expect(addPhotos.mock.calls[0]![1]).toBeNull()
    expect(addPhotos.mock.calls[0]![0][0]?.path).toEqual(['Photos'])

    const navAlbums = vi.fn()
    const addAlbums = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/albums/abc', folderId: 'f1', navigate: navAlbums, add: addAlbums })
    expect(navAlbums).toHaveBeenCalledWith('/photos')
    expect(addAlbums.mock.calls[0]![1]).toBeNull()
    expect(addAlbums.mock.calls[0]![0][0]?.path).toEqual(['Photos'])

    const navFiles = vi.fn()
    const addFiles = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/files/f1', folderId: 'f1', navigate: navFiles, add: addFiles })
    expect(navFiles).not.toHaveBeenCalled()
    expect(addFiles.mock.calls[0]![1]).toBe('f1')
    expect(addFiles.mock.calls[0]![0][0]?.path).toEqual([])

    const navStorage = vi.fn()
    const addStorage = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    await receiveLaunchedFiles([handle], { site: 'drive', location: '/storage', folderId: null, navigate: navStorage, add: addStorage })
    expect(navStorage).toHaveBeenCalledWith('/files')
    expect(addStorage.mock.calls[0]![1]).toBeNull()
  })

  test('walks directory handles and preserves file handles inside them', async () => {
    const nested = fileHandle('inside.jpg')
    const folder = dirHandle('Trip', [nested])
    const navigate = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    const result = await receiveLaunchedFiles([folder], { site: 'drive', location: '/files', folderId: null, navigate, add })
    expect(result).toEqual({ added: 1, failed: 0 })
    const [picked] = add.mock.calls[0]!
    expect(picked.map(item => [item.file.name, item.path, item.handle])).toEqual([
      ['inside.jpg', ['Trip'], nested],
    ])
  })

  test('uploads readable handles even when another handle in the batch fails', async () => {
    const good1 = fileHandle('one.jpg', '1', 'image/jpeg')
    const broken = failingHandle('gone.jpg')
    const good2 = fileHandle('two.png', '2', 'image/png')
    const navigate = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    const result = await receiveLaunchedFiles([good1, broken, good2], { site: 'photos', location: '/photos', folderId: null, navigate, add })
    expect(result).toEqual({ added: 2, failed: 1 })
    expect(add.mock.calls[0]![0].map(item => item.file.name)).toEqual(['one.jpg', 'two.png'])
  })

  test('when every handle fails, reports count without navigating or adding', async () => {
    const navigate = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    const result = await receiveLaunchedFiles([failingHandle('a.jpg'), failingHandle('b.jpg')], {
      site: 'photos',
      location: '/albums',
      folderId: null,
      navigate,
      add,
    })
    expect(result).toEqual({ added: 0, failed: 2 })
    expect(navigate).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
  })

  test('ignores empty file lists and empty directories', async () => {
    const navigate = vi.fn()
    const add = vi.fn(async (_picked: readonly Picked[], _parentId: string | null) => {})
    expect(await receiveLaunchedFiles([], { site: 'photos', location: '/photos', folderId: null, navigate, add })).toEqual({ added: 0, failed: 0 })
    expect(await receiveLaunchedFiles([dirHandle('Empty', [])], { site: 'photos', location: '/photos', folderId: null, navigate, add })).toEqual({ added: 0, failed: 0 })
    expect(navigate).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
  })
})
