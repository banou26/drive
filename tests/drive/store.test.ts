import { describe, expect, test } from 'vite-plus/test'

import { createMemoryLocalHandleStore, type LocalDirectoryHandle, type LocalFileHandle } from '../../src/drive/adapters'
import { decodeIndex, encodeIndex, getFileReplicas, getFknReplica } from '../../src/drive/index-codec'
import { createMockBackendWithControls } from '../../src/drive/mock-backend'
import { createDriveStore, type UploadAttachment } from '../../src/drive/store'
import { FKN_BACKEND_ID, type DriveBackend, type DriveFileEntry, type DriveIndex } from '../../src/drive/types'

type MemDir = { name: string, dirs: Map<string, MemDir>, files: Map<string, Uint8Array> }

const wrapMemDir = (node: MemDir, opts: { failRead?: () => boolean } = {}): LocalDirectoryHandle => ({
  kind: 'directory',
  name: node.name,
  queryPermission: async () => 'granted',
  requestPermission: async () => 'granted',
  getDirectoryHandle: async (name, o) => {
    let sub = node.dirs.get(name)
    if (!sub) {
      if (!o?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
      sub = { name, dirs: new Map(), files: new Map() }
      node.dirs.set(name, sub)
    }
    return wrapMemDir(sub, opts)
  },
  getFileHandle: async (name, o): Promise<LocalFileHandle> => {
    if (!node.files.has(name) && !o?.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
    return {
      kind: 'file',
      name,
      getFile: async () => {
        if (opts.failRead?.()) throw new Error('Simulated primary disk read failure')
        const bytes = node.files.get(name)
        if (!bytes) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
        return new File([new Uint8Array(bytes)], name)
      },
      createWritable: async () => {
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
    if (!node.files.delete(name) && !node.dirs.delete(name)) {
      throw Object.assign(new Error('Not found'), { name: 'NotFoundError' })
    }
  },
})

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

  test('re-reads after write and re-applies missing mutation when another device overwrites last-writer-wins index', async () => {
    const controls = createMockBackendWithControls()
    let remoteOverwriteInjected = false
    const deviceBFolderId = 'device-b-folder'
    const origWrite = controls.backend.writeIndex
    const racyBackend: DriveBackend = {
      ...controls.backend,
      writeIndex: async (bytes, ifUpdatedAt) => {
        const res = await origWrite(bytes, ifUpdatedAt)
        if (!remoteOverwriteInjected) {
          remoteOverwriteInjected = true
          // Simulate Device B simultaneously overwriting without Device A's entry
          const remoteIndex: DriveIndex = {
            v: 1,
            entries: {
              [deviceBFolderId]: {
                id: deviceBFolderId,
                kind: 'folder',
                parentId: null,
                name: 'From Device B',
                createdAt: 100,
                updatedAt: 100,
              },
            },
          }
          await origWrite(encodeIndex(remoteIndex))
        }
        return res
      },
    }

    const store = createDriveStore(racyBackend)
    await store.init()

    const folderA = await store.createFolder(null, 'From Device A')
    const persisted = await controls.backend.readIndex()
    expect(persisted.status).toBe('ok')
    if (persisted.status === 'ok') {
      expect(persisted.index.entries[folderA.id]?.name).toBe('From Device A')
      expect(persisted.index.entries[deviceBFolderId]?.name).toBe('From Device B')
    }
    store.destroy()
  })

  test('replays pending upload journal entries for matching account on init and skips other accounts', async () => {
    const controls = createMockBackendWithControls()
    const putA = await controls.backend.putObject(new Blob(['recovered']))
    const records = new Map<string, { url: string, accountName: string, attachment: UploadAttachment }>([
      [
        putA.url,
        {
          url: putA.url,
          accountName: 'banou',
          attachment: {
            parentId: null,
            name: 'recovered.txt',
            mime: 'text/plain',
            size: putA.size,
            url: putA.url,
            key: putA.key,
            createdAt: putA.created,
          },
        },
      ],
      [
        'https://cdn.fkn.app/00000000-0000-4000-8000-000000000099',
        {
          url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000099',
          accountName: 'other-user',
          attachment: {
            parentId: null,
            name: 'other.txt',
            mime: 'text/plain',
            size: 5,
            url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000099',
            key: 'Z'.repeat(43),
            createdAt: 10,
          },
        },
      ],
    ])
    const journal = {
      put: async (accountName: string, attachment: UploadAttachment) => {
        records.set(attachment.url, { url: attachment.url, accountName, attachment })
      },
      remove: async (urls: readonly string[]) => {
        for (const u of urls) records.delete(u)
      },
      list: async (accountName: string) =>
        Array.from(records.values())
          .filter((r) => r.accountName === accountName)
          .map((r) => r.attachment),
    }

    const store = (createDriveStore as unknown as (
      b: DriveBackend,
      o?: { journal?: typeof journal },
    ) => ReturnType<typeof createDriveStore>)(controls.backend, { journal })
    await store.init()

    const names = Object.values(store.getSnapshot().index.entries).map((e) => e.name)
    expect(names).toEqual(['recovered.txt'])
    expect(records.has(putA.url)).toBe(false)
    expect(records.has('https://cdn.fkn.app/00000000-0000-4000-8000-000000000099')).toBe(true)
    store.destroy()
  })

  test('scanOrphans and deleteOrphans check fresh remote index and abort if index cannot be read', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    // Device B uploads a >24h object and commits it remotely while this tab has stale memory
    const oldCreated = Date.now() - 100_000_000
    const deviceBSeed = await controls.seedOrphan(42, 100_000_000)
    const remoteIndex: DriveIndex = {
      v: 1,
      entries: {
        'b-file': {
          id: 'b-file',
          kind: 'file',
          parentId: null,
          name: 'device-b.bin',
          mime: 'application/octet-stream',
          size: 42,
          url: deviceBSeed.url,
          key: 'K'.repeat(43),
          createdAt: oldCreated,
          updatedAt: oldCreated,
        },
      },
    }
    await controls.backend.writeIndex(encodeIndex(remoteIndex))

    const orphans = await store.scanOrphans()
    expect(orphans.map((o) => o.url)).not.toContain(deviceBSeed.url)

    // Even if passed directly to deleteOrphans, fresh index protects Device B's live URL
    await store.deleteOrphans([deviceBSeed.url])
    expect((await controls.backend.listObjects()).map((o) => o.url)).toContain(deviceBSeed.url)

    // Abort orphan deletion when remote index becomes locked
    controls.setLocked(true)
    const orphan2 = await controls.seedOrphan(10, 100_000_000)
    await expect(store.deleteOrphans([orphan2.url])).rejects.toThrow()
    expect((await controls.backend.listObjects()).map((o) => o.url)).toContain(orphan2.url)
    store.destroy()
  })

  test('stopSharing streams via putObject without buffering full arrayBuffer in memory', async () => {
    const controls = createMockBackendWithControls()
    let arrayBufferCalled = false
    let receivedStreamInput = false
    const origGet = controls.backend.getObject
    const origPut = controls.backend.putObject

    const streamSpyBackend: DriveBackend = {
      ...controls.backend,
      getObject: async (url, key, opts) => {
        const readable = await origGet(url, key, opts)
        return {
          size: readable.size,
          stream: () => readable.stream(),
          arrayBuffer: async () => {
            arrayBufferCalled = true
            return readable.arrayBuffer()
          },
          slice: (s, e) => readable.slice(s, e),
        }
      },
      putObject: async (data, opts) => {
        if (!(data instanceof Blob) && data.stream instanceof ReadableStream) {
          receivedStreamInput = true
        }
        return origPut(data, opts)
      },
    }

    const store = createDriveStore(streamSpyBackend)
    await store.init()
    const put = await controls.backend.putObject(new Blob(['stream-me']))
    const [file] = await store.attachUploadedFiles([{
      parentId: null,
      name: 'video.mp4',
      mime: 'video/mp4',
      size: put.size,
      url: put.url,
      key: put.key,
      createdAt: put.created,
    }])

    await store.markShared(file!.id)
    const rotated = await store.stopSharing(file!.id)
    expect(rotated).not.toBeNull()
    expect(receivedStreamInput).toBe(true)
    expect(arrayBufferCalled).toBe(false)
    store.destroy()
  })

  test('moveEntries re-validates cycles and target existence against fresh remote index', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const x = await store.createFolder(null, 'X')
    const y = await store.createFolder(null, 'Y')

    // Another device moves Y inside X first -> moving X inside Y must be rejected
    const remote = decodeIndex(encodeIndex(store.getSnapshot().index))
    remote.entries[y.id] = { ...remote.entries[y.id]!, parentId: x.id, updatedAt: Date.now() }
    await controls.backend.writeIndex(encodeIndex(remote))

    await expect(store.moveEntries([x.id], y.id)).rejects.toThrow()
    store.destroy()
  })

  test('emptyTrash reads fresh index so items restored by another device are not deleted', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const put = await controls.backend.putObject(new Blob(['important']))
    const [file] = await store.attachUploadedFiles([{
      parentId: null,
      name: 'important.txt',
      mime: 'text/plain',
      size: put.size,
      url: put.url,
      key: put.key,
      createdAt: put.created,
    }])
    await store.trashEntries([file!.id])

    // Device B restores the file before this tab clicks Empty trash
    const remote = decodeIndex(encodeIndex(store.getSnapshot().index))
    const restoredRemote = { ...remote.entries[file!.id]! }
    delete restoredRemote.trashedAt
    remote.entries[file!.id] = restoredRemote
    await controls.backend.writeIndex(encodeIndex(remote))

    await store.emptyTrash()
    const after = await controls.backend.readIndex()
    expect(after.status).toBe('ok')
    if (after.status === 'ok') {
      expect(after.index.entries[file!.id]).toBeDefined()
    }
    expect((await controls.backend.listObjects()).map((o) => o.url)).toContain(put.url)
    store.destroy()
  })

  test('skips missing deleted CDN objects during pending journal replay and clears journal on orphan/retired wipe', async () => {
    const controls = createMockBackendWithControls()
    const goneUrl = 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000777'
    const deadKey = 'M'.repeat(43)
    const records = new Map<string, { url: string, accountName: string, attachment: UploadAttachment }>([
      [
        goneUrl,
        {
          url: goneUrl,
          accountName: 'banou',
          attachment: {
            parentId: null,
            name: 'deleted-orphan.txt',
            mime: 'text/plain',
            size: 12,
            url: goneUrl,
            key: deadKey,
            createdAt: 100,
          },
        },
      ],
    ])
    const journal = {
      put: async (accountName: string, attachment: UploadAttachment) => {
        records.set(attachment.url, { url: attachment.url, accountName, attachment })
      },
      remove: async (urls: readonly string[]) => {
        for (const u of urls) records.delete(u)
      },
      list: async (accountName: string) =>
        Array.from(records.values())
          .filter((r) => r.accountName === accountName)
          .map((r) => r.attachment),
    }

    const store = createDriveStore(controls.backend, { journal })
    await store.init()

    expect(Object.keys(store.getSnapshot().index.entries)).toEqual([])
    expect(records.has(goneUrl)).toBe(false)

    // deleteOrphans and wipeRetiredStorage also purge removed URLs from journal
    await store.createFolder(null, 'Root')
    const orphan = await controls.seedOrphan(20, 100_000_000)
    await journal.put('banou', {
      parentId: null,
      name: 'late-orphan.txt',
      mime: 'text/plain',
      size: 20,
      url: orphan.url,
      key: deadKey,
      createdAt: orphan.created,
    })
    await store.deleteOrphans([orphan.url])
    expect(records.has(orphan.url)).toBe(false)

    controls.setRetired(true)
    await journal.put('banou', {
      parentId: null,
      name: 'retired-pending.txt',
      mime: 'text/plain',
      size: 5,
      url: goneUrl,
      key: deadKey,
      createdAt: 100,
    })
    await store.wipeRetiredStorage()
    expect(await journal.list('banou')).toEqual([])
    store.destroy()
  })

  test('moveEntries ignores stale deleted ids and stopSharing cleans up new object if index commit fails', async () => {
    const controls = createMockBackendWithControls()
    const store = createDriveStore(controls.backend)
    await store.init()

    const dest = await store.createFolder(null, 'Dest')
    const put = await controls.backend.putObject(new Blob(['payload']))
    const [live] = await store.attachUploadedFiles([{
      parentId: null,
      name: 'live.txt',
      mime: 'text/plain',
      size: put.size,
      url: put.url,
      key: put.key,
      createdAt: put.created,
    }])
    const liveId = live?.id ?? ''

    // Including a deleted/missing id moves the surviving live item instead of throwing
    await store.moveEntries([liveId, 'deleted-elsewhere'], dest.id)
    expect(store.getSnapshot().index.entries[liveId]?.parentId).toBe(dest.id)

    // Fail index write during stopSharing -> newly uploaded object is deleted cleanly
    controls.setLocked(true)
    await expect(store.stopSharing(liveId)).rejects.toThrow()
    const remainingUrls = (await controls.backend.listObjects()).map((o) => o.url)
    expect(remainingUrls).toEqual([put.url])
    store.destroy()
  })

  test('persists sealed backend configs, fails over reads to mirrors, syncs plaintext paths, shares to FKN, and deletes all replicas', async () => {
    const controls = createMockBackendWithControls()
    const handleStore = createMemoryLocalHandleStore()
    let failPrimaryRead = false
    const primaryDir: MemDir = { name: 'Primary', dirs: new Map(), files: new Map() }
    const mirrorDir: MemDir = { name: 'Mirror', dirs: new Map(), files: new Map() }
    await handleStore.set('loc-primary', wrapMemDir(primaryDir, { failRead: () => failPrimaryRead }))
    await handleStore.set('loc-mirror', wrapMemDir(mirrorDir))

    const store = createDriveStore(controls.backend, { handleStore })
    await store.init()

    await store.addBackend({
      id: 'loc-primary',
      kind: 'local',
      name: 'Primary Encrypted',
      folderName: 'Primary',
      encrypted: true,
      mirror: false,
      createdAt: 1,
      updatedAt: 1,
    }, { setAsPrimary: true })

    await store.addBackend({
      id: 'loc-mirror',
      kind: 'local',
      name: 'Mirror Plaintext',
      folderName: 'Mirror',
      encrypted: false,
      mirror: true,
      createdAt: 2,
      updatedAt: 2,
    })

    // Upload encrypted file to primary and mirror plaintext copy to mirror backend
    const router = store.getRouter()
    const folder = await store.createFolder(null, 'Trips')
    const secret = new TextEncoder().encode('super secret travel note')
    const primaryUp = await router.uploadToBackend('loc-primary', new Blob([secret]), {
      relativePath: 'Trips/plan.txt',
      mime: 'text/plain',
    })
    const [entry] = await store.attachUploadedFiles([{
      parentId: folder.id,
      name: 'plan.txt',
      mime: 'text/plain',
      size: primaryUp.size,
      url: primaryUp.url,
      key: primaryUp.key,
      createdAt: primaryUp.replica.updatedAt,
      backendId: primaryUp.replica.backendId,
      locator: primaryUp.replica.locator,
      encrypted: primaryUp.replica.encrypted,
      storedSize: primaryUp.replica.storedSize,
    }])

    const syncRes = await store.syncMirrors()
    expect(syncRes).toEqual({ synced: 1, failed: 0 })

    // Primary stores DKC1 encrypted blob, NOT raw plaintext bytes
    const encBlobNames = Array.from(primaryDir.dirs.get('.fkn-drive')?.dirs.get('blobs')?.files.keys() ?? [])
    expect(encBlobNames).toHaveLength(1)
    const encBytes = primaryDir.dirs.get('.fkn-drive')!.dirs.get('blobs')!.files.get(encBlobNames[0]!)!
    expect(new TextDecoder().decode(encBytes)).not.toContain('super secret')

    // Mirror stores human-readable plaintext path Trips/plan.txt
    expect(mirrorDir.dirs.get('Trips')?.files.get('plan.txt')).toEqual(secret)

    // Primary read fails -> seamlessly falls back to mirror replica!
    failPrimaryRead = true
    const latest = store.getSnapshot().index.entries[entry!.id] as DriveFileEntry
    const opened = await router.readFile(latest)
    expect(opened.replica.backendId).toBe('loc-mirror')
    expect(new Uint8Array(await opened.readable.arrayBuffer())).toEqual(secret)
    failPrimaryRead = false

    // Plaintext rename + folder rename update remote plaintext path in mirror!
    await store.renameEntry(entry!.id, 'itinerary.txt')
    expect(mirrorDir.dirs.get('Trips')?.files.has('plan.txt')).toBe(false)
    expect(mirrorDir.dirs.get('Trips')?.files.get('itinerary.txt')).toEqual(secret)

    await store.renameEntry(folder.id, 'Japan')
    expect(mirrorDir.dirs.get('Trips')?.files.has('itinerary.txt')).toBe(false)
    expect(mirrorDir.dirs.get('Japan')?.files.get('itinerary.txt')).toEqual(secret)

    // Copy external file to FKN Storage to generate public share replica, then revoke share
    const sharedEntry = await store.copyFileToFknAndShare(entry!.id)
    expect(sharedEntry?.shared).toBe(true)
    const fknRep = getFknReplica(sharedEntry!)
    expect(fknRep).not.toBeNull()
    expect(getFileReplicas(sharedEntry!).map((r) => r.backendId)).toEqual(['loc-primary', 'loc-mirror', FKN_BACKEND_ID])

    const rotated = await store.stopSharing(entry!.id)
    expect(rotated?.shared).toBeUndefined()
    expect(getFknReplica(rotated!)?.locator).not.toBe(fknRep!.locator)

    // Permanent delete removes primary, mirror, AND FKN replicas
    await store.deleteForever([entry!.id])
    expect(primaryDir.dirs.get('.fkn-drive')?.dirs.get('blobs')?.files.size).toBe(0)
    expect(mirrorDir.dirs.get('Japan')?.files.size).toBe(0)
    expect(await controls.backend.listObjects()).toEqual([])

    // Removing backend clears local handle and resets defaultBackendId back to FKN
    await store.removeBackend('loc-primary')
    expect(await handleStore.get('loc-primary')).toBeNull()
    expect(store.getSnapshot().backendsConfig.defaultBackendId).toBe(FKN_BACKEND_ID)
    store.destroy()
  })
})
