import { isStorageConflictError } from './backend'
import { createEmptyIndex, encodeIndex, mergeIndices } from './index-codec'
import { findOrphans } from './recovery'
import { collectSubtree, resolveRestoreParent } from './tree'
import type {
  AccountProfile,
  DriveBackend,
  DriveEntry,
  DriveFileEntry,
  DriveFolderEntry,
  DriveIndex,
  QuotaInfo,
  StoredObjectInfo,
} from './types'

export type DriveStatus =
  | 'loading'
  | 'signed-out'
  | 'ready'
  | 'locked'
  | 'retired'
  | 'corrupt'
  | 'unreachable'

export type DriveSnapshot = {
  status: DriveStatus
  account: AccountProfile | null
  index: DriveIndex
  updatedAt: string | null
  quota: QuotaInfo | null
  orphans: StoredObjectInfo[]
  errorMessage: string | null
  busy: boolean
}

export type UploadAttachment = {
  parentId: string | null
  name: string
  mime: string
  size: number
  url: string
  key: string
  createdAt: number
}

const INDEX_LOCK_NAME = 'drive:index'
const SYNC_CHANNEL_NAME = 'drive:index-sync'
const MAX_CAS_RETRIES = 3
const DELETE_CONCURRENCY = 5

const runInSeries = async <T>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> => {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      const item = items[idx]
      if (item !== undefined) await fn(item)
    }
  })
  await Promise.all(workers)
}

export const createDriveStore = (backend: DriveBackend) => {
  let snapshot: DriveSnapshot = {
    status: 'loading',
    account: null,
    index: createEmptyIndex(),
    updatedAt: null,
    quota: null,
    orphans: [],
    errorMessage: null,
    busy: false,
  }

  let generation = 0
  let inProcessLock = Promise.resolve()
  const listeners = new Set<() => void>()
  const accountResetListeners = new Set<() => void>()
  let channel: BroadcastChannel | null = null
  let stopAccountWatch: (() => void) | null = null

  const emit = () => {
    for (const listener of listeners) listener()
  }

  const patch = (next: Partial<DriveSnapshot>) => {
    snapshot = { ...snapshot, ...next }
    emit()
  }

  const withIndexLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const runLocally = () => {
      const next = inProcessLock.then(fn, fn)
      inProcessLock = next.then(() => undefined, () => undefined)
      return next
    }
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(INDEX_LOCK_NAME, () => runLocally())
    }
    return runLocally()
  }

  const broadcastIndex = (updatedAt: string | null, index: DriveIndex) => {
    channel?.postMessage({ updatedAt, index })
  }

  const refreshQuota = async (expectedGen: number): Promise<void> => {
    const quota = await backend.quota()
    if (expectedGen !== generation) return
    patch({ quota })
  }

  const load = async (expectedGen = generation): Promise<void> => {
    patch({ status: 'loading', errorMessage: null })
    const account = await backend.accountInfo()
    if (expectedGen !== generation) return

    if (!account) {
      patch({
        status: 'signed-out',
        account: null,
        index: createEmptyIndex(),
        updatedAt: null,
        quota: null,
        orphans: [],
        errorMessage: null,
      })
      return
    }

    const read = await backend.readIndex()
    if (expectedGen !== generation) return

    if (read.status === 'ok') {
      patch({ status: 'ready', account, index: read.index, updatedAt: read.updatedAt, errorMessage: null })
      void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'missing') {
      patch({ status: 'ready', account, index: createEmptyIndex(), updatedAt: null, errorMessage: null })
      void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'locked') {
      patch({ status: 'locked', account, errorMessage: null })
      return
    }
    if (read.status === 'retired') {
      patch({ status: 'retired', account, errorMessage: read.message })
      void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'corrupt') {
      patch({ status: 'corrupt', account, errorMessage: read.message })
      return
    }
    patch({ status: 'unreachable', account, errorMessage: read.message })
  }

  const init = async (): Promise<void> => {
    if (typeof BroadcastChannel !== 'undefined' && !channel) {
      channel = new BroadcastChannel(SYNC_CHANNEL_NAME)
      channel.onmessage = (event) => {
        const msg = event.data as { updatedAt?: string | null, index?: DriveIndex } | undefined
        if (!msg?.index || snapshot.status !== 'ready') return
        const merged = mergeIndices(msg.index, snapshot.index)
        patch({ index: merged, updatedAt: msg.updatedAt ?? snapshot.updatedAt })
        void refreshQuota(generation)
      }
    }

    if (!stopAccountWatch) {
      stopAccountWatch = await backend.onAccountChange((switched) => {
        if (switched) {
          generation++
          for (const cb of accountResetListeners) cb()
          patch({
            status: 'loading',
            index: createEmptyIndex(),
            updatedAt: null,
            quota: null,
            orphans: [],
            errorMessage: null,
          })
          void load(generation)
          return
        }

        void (async () => {
          const checkGen = generation
          const nextAccount = await backend.accountInfo()
          if (checkGen !== generation) return
          const wasSignedIn = snapshot.account !== null
          const isSignedIn = nextAccount !== null
          if (wasSignedIn !== isSignedIn || nextAccount?.name !== snapshot.account?.name) {
            generation++
            for (const cb of accountResetListeners) cb()
            void load(generation)
          } else if (nextAccount) {
            patch({ account: nextAccount })
            void refreshQuota(checkGen)
          }
        })()
      })
    }

    await load(generation)
  }

  const destroy = () => {
    stopAccountWatch?.()
    stopAccountWatch = null
    channel?.close()
    channel = null
  }

  const mutateIndex = async <T>(
    tx: (current: DriveIndex, now: number) => { next: DriveIndex, result: T },
  ): Promise<T> => {
    const myGen = generation
    return withIndexLock(async () => {
      if (myGen !== generation) throw new Error('Account changed during operation')

      for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
        const read = await backend.readIndex()
        if (myGen !== generation) throw new Error('Account changed during operation')

        let base: DriveIndex
        let expectedUpdatedAt: string | null = null

        if (read.status === 'ok') {
          base = read.index
          expectedUpdatedAt = read.updatedAt
        } else if (read.status === 'missing') {
          base = createEmptyIndex()
        } else if (read.status === 'locked') {
          patch({ status: 'locked' })
          throw new Error('Unlock your encrypted FKN storage to save changes')
        } else if (read.status === 'retired') {
          patch({ status: 'retired', errorMessage: read.message })
          throw new Error(read.message)
        } else {
          throw new Error(read.message)
        }

        const now = Date.now()
        const { next, result } = tx(base, now)
        try {
          const { updatedAt } = await backend.writeIndex(encodeIndex(next), expectedUpdatedAt)
          if (myGen !== generation) throw new Error('Account changed during operation')
          patch({ status: 'ready', index: next, updatedAt, errorMessage: null })
          broadcastIndex(updatedAt, next)
          void refreshQuota(myGen)
          return result
        } catch (error) {
          if (isStorageConflictError(error) && attempt < MAX_CAS_RETRIES - 1) continue
          throw error
        }
      }
      throw new Error('Concurrent update conflict, please retry')
    })
  }

  const createFolder = (parentId: string | null, name: string): Promise<DriveFolderEntry> => {
    const cleanName = name.trim() || 'Untitled folder'
    return mutateIndex((current, now) => {
      const id = crypto.randomUUID()
      const folder: DriveFolderEntry = {
        id,
        kind: 'folder',
        parentId,
        name: cleanName,
        createdAt: now,
        updatedAt: now,
      }
      return {
        next: { ...current, entries: { ...current.entries, [id]: folder } },
        result: folder,
      }
    })
  }

  const ensureFolderPaths = (
    paths: readonly (readonly string[])[],
    rootParentId: string | null,
  ): Promise<Map<string, string | null>> => {
    const cleaned = paths
      .map((segs) => segs.map((s) => s.trim()).filter(Boolean))
      .filter((segs) => segs.length > 0)
    if (cleaned.length === 0) return Promise.resolve(new Map())

    return mutateIndex((current, now) => {
      const entries = { ...current.entries }
      const resolved = new Map<string, string | null>()

      for (const segments of cleaned) {
        const key = segments.join('/')
        if (resolved.has(key)) continue
        let parentId = rootParentId
        for (const seg of segments) {
          const existing = Object.values(entries).find(
            (e) => e.kind === 'folder' && e.parentId === parentId && e.trashedAt === undefined && e.name === seg,
          )
          if (existing) {
            parentId = existing.id
            continue
          }
          const id = crypto.randomUUID()
          entries[id] = {
            id,
            kind: 'folder',
            parentId,
            name: seg,
            createdAt: now,
            updatedAt: now,
          }
          parentId = id
        }
        resolved.set(key, parentId)
      }

      return { next: { ...current, entries }, result: resolved }
    })
  }

  const ensureFolderPath = async (
    segments: readonly string[],
    rootParentId: string | null,
  ): Promise<string | null> => {
    const clean = segments.map((s) => s.trim()).filter(Boolean)
    if (clean.length === 0) return rootParentId
    const map = await ensureFolderPaths([clean], rootParentId)
    return map.get(clean.join('/')) ?? rootParentId
  }

  const attachUploadedFiles = (items: readonly UploadAttachment[]): Promise<DriveFileEntry[]> => {
    if (items.length === 0) return Promise.resolve([])
    return mutateIndex((current, now) => {
      const entries = { ...current.entries }
      const added: DriveFileEntry[] = []
      for (const item of items) {
        const id = crypto.randomUUID()
        const entry: DriveFileEntry = {
          id,
          kind: 'file',
          parentId: item.parentId,
          name: item.name,
          mime: item.mime,
          size: item.size,
          url: item.url,
          key: item.key,
          createdAt: item.createdAt,
          updatedAt: Math.max(now, item.createdAt),
        }
        entries[id] = entry
        added.push(entry)
      }
      return { next: { ...current, entries }, result: added }
    })
  }

  const renameEntry = (id: string, nextName: string): Promise<void> => {
    const clean = nextName.trim()
    if (!clean) return Promise.resolve()
    return mutateIndex((current, now) => {
      const existing = current.entries[id]
      if (!existing) return { next: current, result: undefined }
      return {
        next: {
          ...current,
          entries: { ...current.entries, [id]: { ...existing, name: clean, updatedAt: now } },
        },
        result: undefined,
      }
    })
  }

  const moveEntries = (ids: readonly string[], targetFolderId: string | null): Promise<void> =>
    mutateIndex((current, now) => {
      const entries = { ...current.entries }
      for (const id of ids) {
        const existing = entries[id]
        if (!existing) continue
        entries[id] = { ...existing, parentId: targetFolderId, updatedAt: now }
      }
      return { next: { ...current, entries }, result: undefined }
    })

  const setStarred = (ids: readonly string[], starred: boolean): Promise<void> =>
    mutateIndex((current, now) => {
      const entries = { ...current.entries }
      for (const id of ids) {
        const existing = entries[id]
        if (!existing) continue
        const copy: DriveEntry = { ...existing, updatedAt: now }
        if (starred) copy.starred = true
        else delete copy.starred
        entries[id] = copy
      }
      return { next: { ...current, entries }, result: undefined }
    })

  const trashEntries = (ids: readonly string[]): Promise<void> =>
    mutateIndex((current, now) => {
      const entries = { ...current.entries }
      for (const id of ids) {
        const existing = entries[id]
        if (!existing || existing.trashedAt !== undefined) continue
        entries[id] = { ...existing, trashedAt: now, updatedAt: now }
      }
      return { next: { ...current, entries }, result: undefined }
    })

  const restoreEntries = (ids: readonly string[]): Promise<void> =>
    mutateIndex((current, now) => {
      const entries = { ...current.entries }
      for (const id of ids) {
        const existing = entries[id]
        if (!existing || existing.trashedAt === undefined) continue
        const parentId = resolveRestoreParent(entries, existing)
        const restored: DriveEntry = { ...existing, parentId, updatedAt: now }
        delete restored.trashedAt
        entries[id] = restored
      }
      return { next: { ...current, entries }, result: undefined }
    })

  const deleteForever = async (ids: readonly string[]): Promise<void> => {
    const myGen = generation
    // Always remove entries from the sealed index BEFORE deleting CDN objects so no broken rows remain.
    const urlsToDelete = await mutateIndex((current, now) => {
      const subtree = collectSubtree(current.entries, ids)
      const entries = { ...current.entries }
      const tombstones = { ...(current.tombstones ?? {}) }
      const urls: string[] = []

      for (const node of subtree) {
        delete entries[node.id]
        tombstones[node.id] = now
        if (node.kind === 'file') {
          urls.push(node.url)
          if (node.thumb) urls.push(node.thumb.url)
        }
      }

      return { next: { ...current, entries, tombstones }, result: urls }
    })

    if (myGen !== generation || urlsToDelete.length === 0) return
    await runInSeries(urlsToDelete, DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
    if (myGen === generation) void refreshQuota(myGen)
  }

  const emptyTrash = async (): Promise<void> => {
    const trashedIds = Object.values(snapshot.index.entries)
      .filter((entry) => entry.trashedAt !== undefined)
      .map((entry) => entry.id)
    if (trashedIds.length === 0) return
    await deleteForever(trashedIds)
  }

  const markShared = (id: string): Promise<DriveFileEntry | null> =>
    mutateIndex((current, now) => {
      const existing = current.entries[id]
      if (!existing || existing.kind !== 'file') return { next: current, result: null }
      const updated: DriveFileEntry = { ...existing, shared: true, updatedAt: now }
      return {
        next: { ...current, entries: { ...current.entries, [id]: updated } },
        result: updated,
      }
    })

  const stopSharing = async (id: string): Promise<DriveFileEntry | null> => {
    const myGen = generation
    const entry = snapshot.index.entries[id]
    if (!entry || entry.kind !== 'file') return null

    const readable = await backend.getObject(entry.url, entry.key)
    if (myGen !== generation) throw new Error('Account changed during operation')
    const rawBytes = await readable.arrayBuffer()
    if (myGen !== generation) throw new Error('Account changed during operation')

    const uploaded = await backend.putObject(new Blob([rawBytes], { type: entry.mime }))
    if (myGen !== generation) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw new Error('Account changed during operation')
    }

    const oldUrl = entry.url
    const updated = await mutateIndex((current, now) => {
      const fresh = current.entries[id]
      if (!fresh || fresh.kind !== 'file') return { next: current, result: null }
      const nextEntry: DriveFileEntry = {
        ...fresh,
        url: uploaded.url,
        key: uploaded.key,
        size: uploaded.size,
        updatedAt: now,
      }
      delete nextEntry.shared
      return {
        next: { ...current, entries: { ...current.entries, [id]: nextEntry } },
        result: nextEntry,
      }
    })

    if (!updated) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      return null
    }
    await backend.deleteObject(oldUrl).catch(() => {})
    if (myGen === generation) void refreshQuota(myGen)
    return updated
  }

  const scanOrphans = async (): Promise<StoredObjectInfo[]> => {
    const myGen = generation
    if (snapshot.status !== 'ready') return []
    const listed = await backend.listObjects()
    if (myGen !== generation || snapshot.status !== 'ready') return []
    const orphans = findOrphans(listed, snapshot.index)
    patch({ orphans })
    return orphans
  }

  const deleteOrphans = async (urls: readonly string[]): Promise<void> => {
    const myGen = generation
    if (urls.length === 0) return
    patch({ busy: true })
    try {
      await runInSeries(urls, DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
      if (myGen !== generation) return
      const deletedSet = new Set(urls)
      patch({ orphans: snapshot.orphans.filter((o) => !deletedSet.has(o.url)) })
      await refreshQuota(myGen)
    } finally {
      if (myGen === generation) patch({ busy: false })
    }
  }

  const wipeRetiredStorage = async (): Promise<void> => {
    const myGen = generation
    patch({ busy: true })
    try {
      const listed = await backend.listObjects()
      if (myGen !== generation) return
      await runInSeries(listed.map((o) => o.url), DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
      if (myGen !== generation) return
      if (backend.removeIndex) {
        await backend.removeIndex()
      } else {
        await backend.writeIndex(encodeIndex(createEmptyIndex()))
      }
      if (myGen !== generation) return
      await load(myGen)
    } finally {
      if (myGen === generation) patch({ busy: false })
    }
  }

  const login = async (): Promise<boolean> => {
    const ok = await backend.login()
    if (ok) await load(generation)
    return ok
  }

  const logout = async (): Promise<void> => {
    await backend.logout()
    generation++
    for (const cb of accountResetListeners) cb()
    await load(generation)
  }

  return {
    getSnapshot: () => snapshot,
    getGeneration: () => generation,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onAccountReset: (listener: () => void) => {
      accountResetListeners.add(listener)
      return () => { accountResetListeners.delete(listener) }
    },
    init,
    destroy,
    refresh: () => load(generation),
    login,
    logout,
    createFolder,
    ensureFolderPath,
    ensureFolderPaths,
    attachUploadedFiles,
    renameEntry,
    moveEntries,
    setStarred,
    trashEntries,
    restoreEntries,
    deleteForever,
    emptyTrash,
    markShared,
    stopSharing,
    scanOrphans,
    deleteOrphans,
    wipeRetiredStorage,
  }
}

export type DriveStore = ReturnType<typeof createDriveStore>
