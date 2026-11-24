import { describe, expect, test } from 'vite-plus/test'

import { encodeIndex } from '../../src/drive/index-codec'
import { createMockBackendWithControls } from '../../src/drive/mock-backend'
import { createDriveStore } from '../../src/drive/store'
import type { DriveBackend, DriveIndex } from '../../src/drive/types'

describe('drive store', () => {
  test('deletes entries from index BEFORE deleting objects, preventing broken rows if object delete fails', async () => {
    const { backend } = createMockBackendWithControls()
    const events: string[] = []
    const origWrite = backend.writeIndex
    const origDelete = backend.deleteObject
    const instrumented: DriveBackend = {
      ...backend,
      writeIndex: async (bytes, ifUpdatedAt) => {
        events.push('writeIndex')
        return origWrite(bytes, ifUpdatedAt)
      },
      deleteObject: async () => {
        events.push('deleteObject')
        throw new Error('simulated network blip')
      },
    }

    const store = createDriveStore(instrumented)
    await store.init()

    const uploaded = await backend.putObject(new Blob(['hello']))
    const added = await store.attachUploadedFiles([{
      parentId: null,
      name: 'hello.txt',
      mime: 'text/plain',
      size: uploaded.size,
      url: uploaded.url,
      key: uploaded.key,
      createdAt: uploaded.created,
    }])

    events.length = 0
    await store.deleteForever([added[0]!.id])
    expect(events).toEqual(['writeIndex', 'deleteObject'])
    expect(Object.keys(store.getSnapshot().index.entries)).toEqual([])
    // Restoring the real delete cleans up cleanly
    await origDelete(uploaded.url)
    store.destroy()
  })

  test('stopSharing rotates object key, updates index, and removes old CDN object', async () => {
    const { backend } = createMockBackendWithControls()
    const store = createDriveStore(backend)
    await store.init()

    const payload = new TextEncoder().encode('secret report bytes')
    const put = await backend.putObject(new Blob([payload], { type: 'text/plain' }))
    const [entry] = await store.attachUploadedFiles([{
      parentId: null,
      name: 'secret.txt',
      mime: 'text/plain',
      size: payload.length,
      url: put.url,
      key: put.key,
      createdAt: put.created,
    }])

    const shared = await store.markShared(entry!.id)
    expect(shared?.shared).toBe(true)

    const rotated = await store.stopSharing(entry!.id)
    expect(rotated).not.toBeNull()
    expect(rotated!.url).not.toBe(put.url)
    expect(rotated!.key).not.toBe(put.key)
    expect(rotated!.shared).toBeUndefined()

    // Old share URL is gone; new file bytes open intact
    await expect(backend.getObject(put.url, put.key)).rejects.toThrow(/no object/i)
    const reopened = await backend.getObject(rotated!.url, rotated!.key)
    expect(new Uint8Array(await reopened.arrayBuffer())).toEqual(payload)
    store.destroy()
  })

  test('account switch wipes in-memory state immediately', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    await store.createFolder(null, 'Private')
    expect(Object.keys(store.getSnapshot().index.entries)).toHaveLength(1)

    controls.setSignedIn(false, true)
    await new Promise((r) => setTimeout(r, 20))
    expect(store.getSnapshot().status).toBe('signed-out')
    expect(Object.keys(store.getSnapshot().index.entries)).toEqual([])
    store.destroy()
  })

  test('scanOrphans runs only when ready and deleteOrphans clears confirmed orphans', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const kept = await controls.backend.putObject(new Blob(['keep']))
    await store.attachUploadedFiles([{
      parentId: null,
      name: 'keep.txt',
      mime: 'text/plain',
      size: kept.size,
      url: kept.url,
      key: kept.key,
      createdAt: kept.created,
    }])

    const orphan = await controls.seedOrphan(32, 90_000_000)
    const found = await store.scanOrphans()
    expect(found.map((o) => o.url)).toEqual([orphan.url])

    await store.deleteOrphans([orphan.url])
    expect(store.getSnapshot().orphans).toEqual([])
    expect((await controls.backend.listObjects()).map((o) => o.url)).toEqual([kept.url])
    store.destroy()
  })

  test('wipeRetiredStorage clears objects and resets retired index', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const put = await controls.backend.putObject(new Blob(['old']))
    await store.attachUploadedFiles([{
      parentId: null,
      name: 'old.txt',
      mime: 'text/plain',
      size: put.size,
      url: put.url,
      key: put.key,
      createdAt: put.created,
    }])

    controls.setRetired(true)
    await store.refresh()
    expect(store.getSnapshot().status).toBe('retired')

    await store.wipeRetiredStorage()
    expect(store.getSnapshot().status).toBe('ready')
    expect(Object.keys(store.getSnapshot().index.entries)).toEqual([])
    expect(await controls.backend.listObjects()).toEqual([])
    store.destroy()
  })

  test('trash and restore handle missing parent cleanly', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const folder = await store.createFolder(null, 'Dir')
    const filePut = await controls.backend.putObject(new Blob(['a']))
    const [file] = await store.attachUploadedFiles([{
      parentId: folder.id,
      name: 'a.txt',
      mime: 'text/plain',
      size: 1,
      url: filePut.url,
      key: filePut.key,
      createdAt: filePut.created,
    }])

    await store.trashEntries([file!.id])
    expect(store.getSnapshot().index.entries[file!.id]?.trashedAt).toBeDefined()

    // Delete parent while file is in Trash -> restore places file in My Drive root
    const current = store.getSnapshot().index
    const next: DriveIndex = {
      ...current,
      entries: Object.fromEntries(Object.entries(current.entries).filter(([k]) => k !== folder.id)),
    }
    await controls.backend.writeIndex(encodeIndex(next))
    await store.refresh()

    await store.restoreEntries([file!.id])
    const restored = store.getSnapshot().index.entries[file!.id]
    expect(restored?.trashedAt).toBeUndefined()
    expect(restored?.parentId).toBeNull()
    store.destroy()
  })
})
