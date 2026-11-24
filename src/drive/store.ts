import { isStorageConflictError } from './backend'
import { createEmptyIndex, encodeIndex, mergeIndices } from './index-codec'
import { createIndexedDbJournal, type PendingUploadJournal } from './pending-journal'
import { findOrphans } from './recovery'
import { canMove, collectSubtree, resolveRestoreParent } from './tree'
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
const MAX_CAS_RETRIES = 4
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

const collectReferencedUrls = (index: DriveIndex): Set<string> => {
  const urls = new Set<string>()
  for (const entry of Object.values(index.entries)) {
    if (entry.kind !== 'file') continue
    urls.add(entry.url)
    if (entry.thumb) urls.add(entry.thumb.url)
  }
  return urls
}

export const createDriveStore = (
  backend: DriveBackend,
  options: { journal?: PendingUploadJournal } = {},
) => {
  const journal = options.journal ?? createIndexedDbJournal()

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
  let visibilityHandler: (() => void) | null = null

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

  const mutateIndex = async <T>(
    tx: (current: DriveIndex, now: number) => { next: DriveIndex, result: T, skipped?: boolean },
    verify?: (persisted: DriveIndex, result: T) => boolean,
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
        const { next, result, skipped } = tx(base, now)
        if (skipped) {
          patch({ status: 'ready', index: base, updatedAt: expectedUpdatedAt, errorMessage: null })
          return result
        }

        try {
          const { updatedAt } = await backend.writeIndex(encodeIndex(next), expectedUpdatedAt)
          if (myGen !== generation) throw new Error('Account changed during operation')

          // Re-read after write so last-writer-wins overwrites from another device are detected and re-applied.
          const confirm = await backend.readIndex()
          if (myGen !== generation) throw new Error('Account changed during operation')

          if (confirm.status === 'ok') {
            if (verify && !verify(confirm.index, result)) {
              if (attempt < MAX_CAS_RETRIES - 1) continue
              throw new Error('Concurrent update conflict, please retry')
            }
            const persistedUpdatedAt = confirm.updatedAt ?? updatedAt
            patch({ status: 'ready', index: confirm.index, updatedAt: persistedUpdatedAt, errorMessage: null })
            broadcastIndex(persistedUpdatedAt, confirm.index)
            void refreshQuota(myGen)
            return result
          }

          if (confirm.status === 'missing' && Object.keys(next.entries).length > 0) {
            if (attempt < MAX_CAS_RETRIES - 1) continue
            throw new Error('Concurrent update conflict, please retry')
          }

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

  const attachUploadedFiles = async (items: readonly UploadAttachment[]): Promise<DriveFileEntry[]> => {
    if (items.length === 0) return []
    const added = await mutateIndex(
      (current, now) => {
        const entries = { ...current.entries }
        const existingUrls = collectReferencedUrls(current)
        const inserted: DriveFileEntry[] = []
        for (const item of items) {
          if (existingUrls.has(item.url)) continue
          existingUrls.add(item.url)
          const parent = item.parentId !== null ? entries[item.parentId] : null
          const safeParentId = parent && parent.kind === 'folder' && parent.trashedAt === undefined
            ? item.parentId
            : null
          const id = crypto.randomUUID()
          const entry: DriveFileEntry = {
            id,
            kind: 'file',
            parentId: safeParentId,
            name: item.name,
            mime: item.mime,
            size: item.size,
            url: item.url,
            key: item.key,
            createdAt: item.createdAt,
            updatedAt: Math.max(now, item.createdAt),
          }
          entries[id] = entry
          inserted.push(entry)
        }
        return {
          next: inserted.length > 0 ? { ...current, entries } : current,
          result: inserted,
          skipped: inserted.length === 0,
        }
      },
      (persisted) => {
        const urls = collectReferencedUrls(persisted)
        return items.every((item) => urls.has(item.url))
      },
    )
    await journal.remove(items.map((item) => item.url)).catch(() => {})
    return added
  }

  const replayPendingUploads = async (
    accountName: string,
    loadedIndex: DriveIndex,
    expectedGen: number,
  ): Promise<void> => {
    const pending = await journal.list(accountName).catch(() => [])
    if (pending.length === 0 || expectedGen !== generation) return
    const refs = collectReferencedUrls(loadedIndex)
    const alreadyCommitted = pending.filter((item) => refs.has(item.url))
    const missing = pending.filter((item) => !refs.has(item.url))
    if (alreadyCommitted.length > 0) {
      await journal.remove(alreadyCommitted.map((item) => item.url)).catch(() => {})
    }
    if (missing.length > 0 && expectedGen === generation) {
      let listed: StoredObjectInfo[]
      try {
        listed = await backend.listObjects()
      } catch {
        return
      }
      if (expectedGen !== generation) return
      const readyUrls = new Set(listed.filter((o) => o.status === 'ready').map((o) => o.url))
      const alive = missing.filter((item) => readyUrls.has(item.url))
      const dead = missing.filter((item) => !readyUrls.has(item.url))
      if (dead.length > 0) {
        await journal.remove(dead.map((item) => item.url)).catch(() => {})
      }
      if (alive.length > 0 && expectedGen === generation) {
        await attachUploadedFiles(alive).catch(() => {})
      }
    }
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
      await replayPendingUploads(account.name, read.index, expectedGen)
      if (expectedGen === generation) void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'missing') {
      const empty = createEmptyIndex()
      patch({ status: 'ready', account, index: empty, updatedAt: null, errorMessage: null })
      await replayPendingUploads(account.name, empty, expectedGen)
      if (expectedGen === generation) void refreshQuota(expectedGen)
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

  const syncInBackground = async (): Promise<void> => {
    if (snapshot.status !== 'ready') return
    const myGen = generation
    const read = await withIndexLock(() => backend.readIndex()).catch(() => null)
    if (!read || myGen !== generation || snapshot.status !== 'ready') return
    if (read.status === 'ok') {
      patch({ index: read.index, updatedAt: read.updatedAt })
      void refreshQuota(myGen)
    } else if (read.status === 'missing') {
      patch({ index: createEmptyIndex(), updatedAt: null })
      void refreshQuota(myGen)
    } else if (read.status === 'locked') {
      patch({ status: 'locked' })
    } else if (read.status === 'retired') {
      patch({ status: 'retired', errorMessage: read.message })
    }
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

    if (typeof document !== 'undefined' && !visibilityHandler) {
      visibilityHandler = () => {
        if (document.visibilityState === 'visible') void syncInBackground()
      }
      document.addEventListener('visibilitychange', visibilityHandler)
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
    if (typeof document !== 'undefined' && visibilityHandler) {
      document.removeEventListener('visibilitychange', visibilityHandler)
    }
    visibilityHandler = null
    channel?.close()
    channel = null
  }

  const recordPendingUpload = async (attachment: UploadAttachment): Promise<void> => {
    const accountName = snapshot.account?.name
    if (accountName === undefined) return
    await journal.put(accountName, attachment)
  }

  const discardUnreferencedUpload = async (url: string): Promise<void> => {
    const myGen = generation
    const deleted = await withIndexLock(async () => {
      await journal.remove([url]).catch(() => {})
      if (myGen !== generation) return false
      const read = await backend.readIndex()
      if (myGen !== generation) return false
      const canDelete = read.status === 'missing'
        || (read.status === 'ok' && !collectReferencedUrls(read.index).has(url))
      if (!canDelete) return false
      await backend.deleteObject(url).catch(() => {})
      return true
    })
    if (deleted && myGen === generation) void refreshQuota(myGen)
  }

  const createFolder = (parentId: string | null, name: string): Promise<DriveFolderEntry> => {
    const cleanName = name.trim() || 'Untitled folder'
    return mutateIndex(
      (current, now) => {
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
      },
      (persisted, folder) => Boolean(persisted.entries[folder.id] || persisted.tombstones?.[folder.id]),
    )
  }

  const ensureFolderPaths = (
    paths: readonly (readonly string[])[],
    rootParentId: string | null,
  ): Promise<Map<string, string | null>> => {
    const cleaned = paths
      .map((segs) => segs.map((s) => s.trim()).filter(Boolean))
      .filter((segs) => segs.length > 0)
    if (cleaned.length === 0) return Promise.resolve(new Map())

    return mutateIndex(
      (current, now) => {
        const entries = { ...current.entries }
        const resolved = new Map<string, string | null>()
        let mutated = false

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
            mutated = true
            parentId = id
          }
          resolved.set(key, parentId)
        }

        return { next: mutated ? { ...current, entries } : current, result: resolved, skipped: !mutated }
      },
      (persisted, resolved) => {
        for (const folderId of resolved.values()) {
          if (folderId !== null && !persisted.entries[folderId]) return false
        }
        return true
      },
    )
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

  const renameEntry = (id: string, nextName: string): Promise<void> => {
    const clean = nextName.trim()
    if (!clean) return Promise.resolve()
    return mutateIndex<DriveEntry | null>(
      (current, now) => {
        const existing = current.entries[id]
        if (!existing) return { next: current, result: null, skipped: true }
        const updated: DriveEntry = { ...existing, name: clean, updatedAt: now }
        return {
          next: {
            ...current,
            entries: { ...current.entries, [id]: updated },
          },
          result: updated,
        }
      },
      (persisted, updated) =>
        !updated
        || persisted.tombstones?.[updated.id] !== undefined
        || persisted.entries[updated.id]?.name === updated.name,
    ).then(() => undefined)
  }

  const moveEntries = (ids: readonly string[], targetFolderId: string | null): Promise<void> =>
    mutateIndex<string[]>(
      (current, now) => {
        const existingIds = ids.filter((id) => Boolean(current.entries[id]))
        if (existingIds.length === 0) {
          return { next: current, result: [], skipped: true }
        }
        if (!canMove(current.entries, existingIds, targetFolderId)) {
          throw new Error('Cannot move into that folder')
        }
        const entries = { ...current.entries }
        const movedIds: string[] = []
        for (const id of existingIds) {
          const existing = entries[id]
          if (!existing) continue
          entries[id] = { ...existing, parentId: targetFolderId, updatedAt: now }
          movedIds.push(id)
        }
        return { next: { ...current, entries }, result: movedIds, skipped: movedIds.length === 0 }
      },
      (persisted, movedIds) =>
        movedIds.every(
          (id) => persisted.tombstones?.[id] !== undefined || persisted.entries[id]?.parentId === targetFolderId,
        ),
    ).then(() => undefined)

  const setStarred = (ids: readonly string[], starred: boolean): Promise<void> =>
    mutateIndex<string[]>(
      (current, now) => {
        const entries = { ...current.entries }
        const changedIds: string[] = []
        for (const id of ids) {
          const existing = entries[id]
          if (!existing) continue
          const copy: DriveEntry = { ...existing, updatedAt: now }
          if (starred) copy.starred = true
          else delete copy.starred
          entries[id] = copy
          changedIds.push(id)
        }
        return { next: { ...current, entries }, result: changedIds, skipped: changedIds.length === 0 }
      },
      (persisted, changedIds) =>
        changedIds.every(
          (id) => persisted.tombstones?.[id] !== undefined || Boolean(persisted.entries[id]?.starred) === starred,
        ),
    ).then(() => undefined)

  const trashEntries = (ids: readonly string[]): Promise<void> =>
    mutateIndex<string[]>(
      (current, now) => {
        const entries = { ...current.entries }
        const trashedIds: string[] = []
        for (const id of ids) {
          const existing = entries[id]
          if (!existing || existing.trashedAt !== undefined) continue
          entries[id] = { ...existing, trashedAt: now, updatedAt: now }
          trashedIds.push(id)
        }
        return { next: { ...current, entries }, result: trashedIds, skipped: trashedIds.length === 0 }
      },
      (persisted, trashedIds) =>
        trashedIds.every(
          (id) => persisted.tombstones?.[id] !== undefined || persisted.entries[id]?.trashedAt !== undefined,
        ),
    ).then(() => undefined)

  const restoreEntries = (ids: readonly string[]): Promise<void> =>
    mutateIndex<string[]>(
      (current, now) => {
        const entries = { ...current.entries }
        const restoredIds: string[] = []
        for (const id of ids) {
          const existing = entries[id]
          if (!existing || existing.trashedAt === undefined) continue
          const parentId = resolveRestoreParent(entries, existing)
          const restored: DriveEntry = { ...existing, parentId, updatedAt: now }
          delete restored.trashedAt
          entries[id] = restored
          restoredIds.push(id)
        }
        return { next: { ...current, entries }, result: restoredIds, skipped: restoredIds.length === 0 }
      },
      (persisted, restoredIds) =>
        restoredIds.every(
          (id) =>
            persisted.tombstones?.[id] !== undefined
            || (persisted.entries[id] !== undefined && persisted.entries[id]?.trashedAt === undefined),
        ),
    ).then(() => undefined)

  const deleteEntriesFromIndex = async (
    selectIds: (entries: Record<string, DriveEntry>) => readonly string[],
  ): Promise<void> => {
    const myGen = generation
    // Always remove entries from the sealed index BEFORE deleting CDN objects so no broken rows remain.
    const { urls } = await mutateIndex<{ removedIds: string[], urls: string[] }>(
      (current, now) => {
        const targetIds = selectIds(current.entries)
        const subtree = collectSubtree(current.entries, targetIds)
        if (subtree.length === 0) {
          return { next: current, result: { removedIds: [], urls: [] }, skipped: true }
        }
        const entries = { ...current.entries }
        const tombstones = { ...(current.tombstones ?? {}) }
        const removedIds: string[] = []
        const urlsToRemove: string[] = []

        for (const node of subtree) {
          delete entries[node.id]
          tombstones[node.id] = now
          removedIds.push(node.id)
          if (node.kind === 'file') {
            urlsToRemove.push(node.url)
            if (node.thumb) urlsToRemove.push(node.thumb.url)
          }
        }

        return {
          next: { ...current, entries, tombstones },
          result: { removedIds, urls: urlsToRemove },
        }
      },
      (persisted, result) => result.removedIds.every((id) => !persisted.entries[id]),
    )

    if (myGen !== generation || urls.length === 0) return
    await runInSeries(urls, DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
    if (myGen === generation) void refreshQuota(myGen)
  }

  const deleteForever = (ids: readonly string[]): Promise<void> =>
    deleteEntriesFromIndex(() => ids)

  const emptyTrash = (): Promise<void> =>
    deleteEntriesFromIndex((entries) =>
      Object.values(entries)
        .filter((entry) => entry.trashedAt !== undefined)
        .map((entry) => entry.id),
    )

  const markShared = (id: string): Promise<DriveFileEntry | null> =>
    mutateIndex(
      (current, now) => {
        const existing = current.entries[id]
        if (!existing || existing.kind !== 'file') return { next: current, result: null, skipped: true }
        const updated: DriveFileEntry = { ...existing, shared: true, updatedAt: now }
        return {
          next: { ...current, entries: { ...current.entries, [id]: updated } },
          result: updated,
        }
      },
      (persisted, updated) =>
        !updated
        || persisted.tombstones?.[updated.id] !== undefined
        || (persisted.entries[updated.id]?.kind === 'file' && (persisted.entries[updated.id] as DriveFileEntry).shared === true),
    )

  const stopSharing = async (id: string): Promise<DriveFileEntry | null> => {
    const myGen = generation
    const entry = snapshot.index.entries[id]
    if (!entry || entry.kind !== 'file') return null

    const readable = await backend.getObject(entry.url, entry.key)
    if (myGen !== generation) throw new Error('Account changed during operation')

    const uploaded = await backend.putObject({ stream: readable.stream(), size: readable.size })
    if (myGen !== generation) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw new Error('Account changed during operation')
    }

    let updated: DriveFileEntry | null = null
    let previousUrl: string | null = null
    try {
      const committed = await mutateIndex<{ updated: DriveFileEntry | null, previousUrl: string | null }>(
        (current, now) => {
          const fresh = current.entries[id]
          if (!fresh || fresh.kind !== 'file') {
            return { next: current, result: { updated: null, previousUrl: null }, skipped: true }
          }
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
            result: { updated: nextEntry, previousUrl: fresh.url },
          }
        },
        (persisted, result) => {
          if (!result.updated) return true
          if (persisted.tombstones?.[result.updated.id] !== undefined) return true
          const current = persisted.entries[result.updated.id]
          return Boolean(current && current.kind === 'file' && current.url === uploaded.url && !current.shared)
        },
      )
      updated = committed.updated
      previousUrl = committed.previousUrl
    } catch (error) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw error
    }

    if (!updated) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      return null
    }
    if (previousUrl && previousUrl !== uploaded.url) {
      await backend.deleteObject(previousUrl).catch(() => {})
    }
    if (myGen === generation) void refreshQuota(myGen)
    return updated
  }

  const scanOrphans = async (): Promise<StoredObjectInfo[]> => {
    const myGen = generation
    if (snapshot.status !== 'ready') return []

    const freshRead = await withIndexLock(() => backend.readIndex())
    if (myGen !== generation) return []
    if (freshRead.status === 'missing') {
      patch({ index: createEmptyIndex(), updatedAt: null, orphans: [] })
      return []
    }
    if (freshRead.status === 'locked') {
      patch({ status: 'locked' })
      throw new Error('Unlock your encrypted FKN storage to scan unused files')
    }
    if (freshRead.status === 'retired') {
      patch({ status: 'retired', errorMessage: freshRead.message })
      throw new Error(freshRead.message)
    }
    if (freshRead.status !== 'ok') {
      throw new Error(freshRead.message)
    }

    patch({ index: freshRead.index, updatedAt: freshRead.updatedAt })
    const listed = await backend.listObjects()
    if (myGen !== generation || snapshot.status !== 'ready') return []

    const orphans = findOrphans(listed, freshRead.index)
    patch({ orphans })
    return orphans
  }

  const deleteOrphans = async (urls: readonly string[]): Promise<void> => {
    const myGen = generation
    if (urls.length === 0) return
    patch({ busy: true })
    try {
      const { allowedUrls, referenced } = await withIndexLock(async () => {
        const read = await backend.readIndex()
        if (myGen !== generation) {
          return { allowedUrls: [] as string[], referenced: new Set<string>() }
        }
        if (read.status === 'locked') {
          patch({ status: 'locked' })
          throw new Error('Unlock your encrypted FKN storage before deleting unused files')
        }
        if (read.status === 'retired') {
          patch({ status: 'retired', errorMessage: read.message })
          throw new Error(read.message)
        }
        if (read.status !== 'ok') {
          throw new Error(read.status === 'missing' ? 'Index unavailable, aborting unused file deletion' : read.message)
        }
        patch({ index: read.index, updatedAt: read.updatedAt })
        const refs = collectReferencedUrls(read.index)
        return {
          allowedUrls: urls.filter((url) => !refs.has(url)),
          referenced: refs,
        }
      })

      if (myGen !== generation) return
      if (allowedUrls.length > 0) {
        await runInSeries(allowedUrls, DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
        await journal.remove(allowedUrls).catch(() => {})
      }
      if (myGen !== generation) return
      const deletedSet = new Set(allowedUrls)
      patch({
        orphans: snapshot.orphans.filter((o) => !deletedSet.has(o.url) && !referenced.has(o.url)),
      })
      await refreshQuota(myGen)
    } finally {
      if (myGen === generation) patch({ busy: false })
    }
  }

  const wipeRetiredStorage = async (): Promise<void> => {
    const myGen = generation
    const accountName = snapshot.account?.name
    patch({ busy: true })
    try {
      const listed = await backend.listObjects()
      if (myGen !== generation) return
      const urls = listed.map((o) => o.url)
      await runInSeries(urls, DELETE_CONCURRENCY, (url) => backend.deleteObject(url).catch(() => {}))
      await journal.remove(urls).catch(() => {})
      if (accountName !== undefined) {
        const pending = await journal.list(accountName).catch(() => [])
        if (pending.length > 0) {
          await journal.remove(pending.map((item) => item.url)).catch(() => {})
        }
      }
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
    recordPendingUpload,
    discardUnreferencedUpload,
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
