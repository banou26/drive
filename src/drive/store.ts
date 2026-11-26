import { isStorageConflictError } from './backend'
import type { LocalHandleStore } from './adapters'
import { createDefaultBackendsConfig, encodeBackendsConfig } from './backends-codec'
import { createEmptyIndex, encodeIndex, getFileReplicas, getFknReplica, makeExternalEntryUrl, mergeIndices, replicaRefKey } from './index-codec'
import { createIndexedDbJournal, type PendingUploadJournal } from './pending-journal'
import { findOrphans } from './recovery'
import {
  buildEntryRelativePath,
  collectBackendPlaintextLocators,
  createStorageRouter,
  type StorageRouter,
} from './storage-router'
import { canMove, collectSubtree, isEffectivelyTrashed, resolveRestoreParent } from './tree'
import {
  FKN_BACKEND_ID,
  type AccountProfile,
  type BackendsConfig,
  type DriveBackend,
  type DriveEntry,
  type DriveFileEntry,
  type DriveFolderEntry,
  type DriveIndex,
  type ExternalBackendConfig,
  type QuotaInfo,
  type StorageReplica,
  type StoredObjectInfo,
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
  backendsConfig: BackendsConfig
  backendsError: string | null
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
  backendId?: string
  locator?: string
  encrypted?: boolean
  storedSize?: number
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

const collectReferencedReplicaKeys = (index: DriveIndex): Set<string> => {
  const keys = new Set<string>()
  for (const entry of Object.values(index.entries)) {
    if (entry.kind !== 'file') continue
    for (const replica of getFileReplicas(entry)) {
      if (replica.locator) keys.add(replicaRefKey(replica.backendId, replica.locator))
    }
    if (entry.thumb) keys.add(replicaRefKey(FKN_BACKEND_ID, entry.thumb.url))
  }
  return keys
}

const parseUploadTargetRef = (
  target: string | { url: string, backendId?: string, locator?: string },
): { url: string, backendId: string, locator: string } => {
  if (typeof target === 'string') {
    if (target.startsWith('backend://')) {
      const rest = target.slice('backend://'.length)
      const slash = rest.indexOf('/')
      if (slash > 0) {
        return {
          url: target,
          backendId: rest.slice(0, slash),
          locator: rest.slice(slash + 1),
        }
      }
    }
    return { url: target, backendId: FKN_BACKEND_ID, locator: target }
  }
  const backendId = target.backendId ?? FKN_BACKEND_ID
  const locator = target.locator ?? target.url
  return { url: target.url, backendId, locator }
}

const attachmentReplicaRef = (item: UploadAttachment): { backendId: string, locator: string } => {
  if (item.backendId && item.locator) return { backendId: item.backendId, locator: item.locator }
  const parsed = parseUploadTargetRef(item.url)
  return { backendId: item.backendId ?? parsed.backendId, locator: item.locator ?? parsed.locator }
}

export const createDriveStore = (
  backend: DriveBackend,
  options: {
    journal?: PendingUploadJournal
    router?: StorageRouter
    handleStore?: LocalHandleStore
  } = {},
) => {
  const journal = options.journal ?? createIndexedDbJournal()

  let snapshot: DriveSnapshot = {
    status: 'loading',
    account: null,
    index: createEmptyIndex(),
    backendsConfig: createDefaultBackendsConfig(),
    backendsError: null,
    updatedAt: null,
    quota: null,
    orphans: [],
    errorMessage: null,
    busy: false,
  }

  const router = options.router ?? createStorageRouter(backend, {
    handleStore: options.handleStore,
    getBackendsConfig: () => snapshot.backendsConfig,
  })
  router.setConfigProvider(() => snapshot.backendsConfig)

  let generation = 0
  let inProcessLock = Promise.resolve()
  const backendPathLocks = new Map<string, Promise<void>>()
  const listeners = new Set<() => void>()
  const accountResetListeners = new Set<() => void>()
  let channel: BroadcastChannel | null = null
  let stopAccountWatch: (() => void) | null = null
  let visibilityHandler: (() => void) | null = null

  const withBackendPathLock = (backendId: string, fn: () => Promise<void>): Promise<void> => {
    const prev = backendPathLocks.get(backendId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    backendPathLocks.set(backendId, next.then(() => undefined, () => undefined))
    return next
  }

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

  const broadcastBackendsUpdated = () => {
    channel?.postMessage({ backendsUpdated: true })
  }

  const refreshQuota = async (expectedGen: number): Promise<void> => {
    const quota = await backend.quota()
    if (expectedGen !== generation) return
    patch({ quota })
  }

  const readBackendsConfigState = async (): Promise<
    | { status: 'ok', config: BackendsConfig }
    | { status: 'locked' | 'retired' | 'corrupt' | 'unreachable', message: string }
  > => {
    try {
      const res = await backend.readBackendsConfig()
      if (res.status === 'ok') return { status: 'ok', config: res.config }
      if (res.status === 'missing') return { status: 'ok', config: createDefaultBackendsConfig() }
      if (res.status === 'locked') return { status: 'locked', message: 'Unlock your encrypted FKN storage to read storage settings' }
      return { status: res.status, message: res.message }
    } catch (error) {
      return {
        status: 'unreachable',
        message: error instanceof Error ? error.message : 'Unable to read storage backend settings',
      }
    }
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
        const existingKeys = collectReferencedReplicaKeys(current)
        const inserted: DriveFileEntry[] = []
        for (const item of items) {
          const ref = attachmentReplicaRef(item)
          const refKey = replicaRefKey(ref.backendId, ref.locator)
          if (existingKeys.has(refKey)) continue
          existingKeys.add(refKey)

          const parent = item.parentId !== null ? entries[item.parentId] : null
          const safeParentId = parent && parent.kind === 'folder' && parent.trashedAt === undefined
            ? item.parentId
            : null
          const id = crypto.randomUUID()
          const encrypted = item.encrypted ?? true
          const updatedAt = Math.max(now, item.createdAt)
          const replica: StorageReplica = {
            backendId: ref.backendId,
            locator: ref.locator,
            ...(item.key ? { key: item.key } : {}),
            encrypted,
            storedSize: item.storedSize ?? item.size,
            status: 'ready',
            updatedAt,
          }
          const isDefaultFkn = ref.backendId === FKN_BACKEND_ID && encrypted
          const entry: DriveFileEntry = {
            id,
            kind: 'file',
            parentId: safeParentId,
            name: item.name,
            mime: item.mime,
            size: item.size,
            url: item.url,
            key: item.key,
            ...(!isDefaultFkn ? { backendId: ref.backendId, encrypted, replicas: [replica] } : {}),
            createdAt: item.createdAt,
            updatedAt,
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
        const keys = collectReferencedReplicaKeys(persisted)
        return items.every((item) => {
          const ref = attachmentReplicaRef(item)
          return keys.has(replicaRefKey(ref.backendId, ref.locator))
        })
      },
    )
    await journal.remove(items.map((item) => item.url)).catch(() => {})
    return added
  }

  const upsertFileReplica = (
    entryId: string,
    replica: StorageReplica,
    opts: { onlyIfMissingReady?: boolean } = {},
  ): Promise<{ entry: DriveFileEntry | null, applied: boolean }> =>
    mutateIndex<{ entry: DriveFileEntry | null, applied: boolean }>(
      (current, now) => {
        const existing = current.entries[entryId]
        if (!existing || existing.kind !== 'file' || existing.trashedAt !== undefined) {
          return { next: current, result: { entry: null, applied: false }, skipped: true }
        }
        const list = [...getFileReplicas(existing)]
        if (opts.onlyIfMissingReady && list.some((r) => r.backendId === replica.backendId && r.status === 'ready')) {
          return { next: current, result: { entry: existing, applied: false }, skipped: true }
        }
        const idx = list.findIndex((r) => r.backendId === replica.backendId)
        if (idx >= 0) list[idx] = replica
        else list.push(replica)

        const primary = list[0] ?? replica
        const updated: DriveFileEntry = {
          ...existing,
          url: primary.backendId === FKN_BACKEND_ID ? primary.locator : makeExternalEntryUrl(primary.backendId, primary.locator),
          key: primary.key ?? '',
          replicas: list,
          updatedAt: Math.max(now, existing.updatedAt),
        }
        if (primary.backendId !== FKN_BACKEND_ID || !primary.encrypted) {
          updated.backendId = primary.backendId
          updated.encrypted = primary.encrypted
        } else {
          delete updated.backendId
          delete updated.encrypted
        }

        return {
          next: { ...current, entries: { ...current.entries, [entryId]: updated } },
          result: { entry: updated, applied: true },
        }
      },
      (persisted, result) => {
        if (!result.applied || !result.entry) return true
        if (persisted.tombstones?.[result.entry.id] !== undefined) return true
        const current = persisted.entries[result.entry.id]
        if (!current || current.kind !== 'file') return false
        return getFileReplicas(current).some(
          (r) => r.backendId === replica.backendId && r.updatedAt === replica.updatedAt && r.status === replica.status,
        )
      },
    )

  const replayPendingUploads = async (
    accountName: string,
    loadedIndex: DriveIndex,
    expectedGen: number,
  ): Promise<void> => {
    const pending = await journal.list(accountName).catch(() => [])
    if (pending.length === 0 || expectedGen !== generation) return

    const refs = collectReferencedReplicaKeys(loadedIndex)
    const alreadyCommitted: UploadAttachment[] = []
    const missing: UploadAttachment[] = []
    for (const item of pending) {
      const ref = attachmentReplicaRef(item)
      if (refs.has(replicaRefKey(ref.backendId, ref.locator))) alreadyCommitted.push(item)
      else missing.push(item)
    }

    if (alreadyCommitted.length > 0) {
      await journal.remove(alreadyCommitted.map((item) => item.url)).catch(() => {})
    }
    if (missing.length === 0 || expectedGen !== generation) return

    const missingFkn = missing.filter((item) => (item.backendId ?? FKN_BACKEND_ID) === FKN_BACKEND_ID)
    const missingExt = missing.filter((item) => (item.backendId ?? FKN_BACKEND_ID) !== FKN_BACKEND_ID)

    const alive: UploadAttachment[] = []
    const dead: UploadAttachment[] = []

    if (missingFkn.length > 0) {
      try {
        const listed = await backend.listObjects()
        if (expectedGen !== generation) return
        const readyUrls = new Set(listed.filter((o) => o.status === 'ready').map((o) => o.url))
        for (const item of missingFkn) {
          if (readyUrls.has(item.url)) alive.push(item)
          else dead.push(item)
        }
      } catch {
        // Keep FKN items in journal until object listing succeeds.
      }
    }

    for (const item of missingExt) {
      if (expectedGen !== generation) return
      const ref = attachmentReplicaRef(item)
      try {
        const present = await router.existsReplica(ref)
        if (present) alive.push(item)
        else dead.push(item)
      } catch {
        // Leave pending external item in journal while backend is offline.
      }
    }

    if (dead.length > 0 && expectedGen === generation) {
      await journal.remove(dead.map((item) => item.url)).catch(() => {})
    }
    if (alive.length > 0 && expectedGen === generation) {
      await attachUploadedFiles(alive).catch(() => {})
    }
  }

  const load = async (expectedGen = generation): Promise<void> => {
    patch({ status: 'loading', errorMessage: null })
    const account = await backend.accountInfo()
    if (expectedGen !== generation) return

    if (!account) {
      router.setAccountScope(null)
      patch({
        status: 'signed-out',
        account: null,
        index: createEmptyIndex(),
        backendsConfig: createDefaultBackendsConfig(),
        backendsError: null,
        updatedAt: null,
        quota: null,
        orphans: [],
        errorMessage: null,
      })
      return
    }

    router.setAccountScope(account.name)
    const [read, backendsRead] = await Promise.all([
      backend.readIndex(),
      readBackendsConfigState(),
    ])
    if (expectedGen !== generation) return

    if (read.status === 'locked' || backendsRead.status === 'locked') {
      patch({ status: 'locked', account, errorMessage: null, backendsError: null })
      return
    }
    if (read.status === 'retired') {
      patch({ status: 'retired', account, errorMessage: read.message, backendsError: null })
      void refreshQuota(expectedGen)
      return
    }
    if (backendsRead.status === 'retired') {
      patch({ status: 'retired', account, errorMessage: backendsRead.message, backendsError: null })
      void refreshQuota(expectedGen)
      return
    }

    const hadAccountBefore = snapshot.account?.name === account.name
    const backendsConfig = backendsRead.status === 'ok'
      ? backendsRead.config
      : hadAccountBefore
        ? snapshot.backendsConfig
        : createDefaultBackendsConfig()
    const backendsError = backendsRead.status === 'ok' ? null : backendsRead.message

    if (read.status === 'ok') {
      patch({
        status: 'ready',
        account,
        index: read.index,
        backendsConfig,
        backendsError,
        updatedAt: read.updatedAt,
        errorMessage: null,
      })
      await replayPendingUploads(account.name, read.index, expectedGen)
      if (expectedGen === generation) void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'missing') {
      const empty = createEmptyIndex()
      patch({
        status: 'ready',
        account,
        index: empty,
        backendsConfig,
        backendsError,
        updatedAt: null,
        errorMessage: null,
      })
      await replayPendingUploads(account.name, empty, expectedGen)
      if (expectedGen === generation) void refreshQuota(expectedGen)
      return
    }
    if (read.status === 'corrupt') {
      patch({ status: 'corrupt', account, errorMessage: read.message, backendsError })
      return
    }
    patch({ status: 'unreachable', account, errorMessage: read.message, backendsError })
  }

  const syncInBackground = async (): Promise<void> => {
    if (snapshot.status !== 'ready') return
    const myGen = generation
    const res = await withIndexLock(async () => {
      const [indexRead, backendsRead] = await Promise.all([
        backend.readIndex().catch(() => null),
        readBackendsConfigState(),
      ])
      return { indexRead, backendsRead }
    }).catch(() => null)
    if (!res?.indexRead || myGen !== generation || snapshot.status !== 'ready') return
    const { indexRead, backendsRead } = res
    const nextBackendsPatch: Partial<DriveSnapshot> = backendsRead.status === 'ok'
      ? { backendsConfig: backendsRead.config, backendsError: null }
      : backendsRead.status === 'corrupt' || backendsRead.status === 'unreachable'
        ? { backendsError: backendsRead.message }
        : {}

    if (indexRead.status === 'ok') {
      patch({ index: indexRead.index, updatedAt: indexRead.updatedAt, ...nextBackendsPatch })
      void refreshQuota(myGen)
    } else if (indexRead.status === 'missing') {
      patch({ index: createEmptyIndex(), updatedAt: null, ...nextBackendsPatch })
      void refreshQuota(myGen)
    } else if (indexRead.status === 'locked') {
      patch({ status: 'locked' })
    } else if (indexRead.status === 'retired') {
      patch({ status: 'retired', errorMessage: indexRead.message })
    }
  }

  const init = async (): Promise<void> => {
    if (typeof BroadcastChannel !== 'undefined' && !channel) {
      channel = new BroadcastChannel(SYNC_CHANNEL_NAME)
      channel.onmessage = (event) => {
        const msg = event.data as { updatedAt?: string | null, index?: DriveIndex, backendsUpdated?: boolean } | undefined
        if (snapshot.status !== 'ready') return
        if (msg?.backendsUpdated) {
          const myGen = generation
          void withIndexLock(() => readBackendsConfigState()).then((backendsRead) => {
            if (myGen !== generation || snapshot.status !== 'ready') return
            if (backendsRead.status === 'ok') {
              router.clearCache()
              patch({ backendsConfig: backendsRead.config, backendsError: null })
            } else if (backendsRead.status === 'corrupt' || backendsRead.status === 'unreachable') {
              patch({ backendsError: backendsRead.message })
            }
          }).catch(() => {})
          return
        }
        if (!msg?.index) return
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
          router.setAccountScope(null)
          router.clearCache()
          for (const cb of accountResetListeners) cb()
          patch({
            status: 'loading',
            index: createEmptyIndex(),
            backendsConfig: createDefaultBackendsConfig(),
            backendsError: null,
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
            router.setAccountScope(null)
            router.clearCache()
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

  const saveBackendsConfig = async (
    updater: (current: BackendsConfig) => BackendsConfig,
  ): Promise<BackendsConfig> => {
    const myGen = generation
    return withIndexLock(async () => {
      if (myGen !== generation) throw new Error('Account changed during operation')
      const read = await backend.readBackendsConfig()
      if (myGen !== generation) throw new Error('Account changed during operation')

      let base: BackendsConfig
      if (read.status === 'ok') {
        base = read.config
      } else if (read.status === 'missing') {
        base = createDefaultBackendsConfig()
      } else if (read.status === 'locked') {
        patch({ status: 'locked' })
        throw new Error('Unlock your encrypted FKN storage to save changes')
      } else if (read.status === 'retired') {
        patch({ status: 'retired', errorMessage: read.message })
        throw new Error(read.message)
      } else {
        throw new Error(read.message)
      }

      const next: BackendsConfig = {
        ...updater(base),
        v: 1,
        updatedAt: Date.now(),
      }
      await backend.writeBackendsConfig(encodeBackendsConfig(next))
      if (myGen !== generation) throw new Error('Account changed during operation')
      router.clearCache()
      patch({ backendsConfig: next, backendsError: null })
      broadcastBackendsUpdated()
      return next
    })
  }

  const resetBackendsConfig = async (): Promise<BackendsConfig> => {
    const myGen = generation
    return withIndexLock(async () => {
      if (myGen !== generation) throw new Error('Account changed during operation')
      const priorIds = snapshot.backendsConfig.backends.map((b) => b.id)
      const next = createDefaultBackendsConfig()
      await backend.writeBackendsConfig(encodeBackendsConfig(next))
      if (myGen !== generation) throw new Error('Account changed during operation')
      router.clearCache()
      for (const id of priorIds) {
        await router.handleStore.delete(router.getLocalHandleKey(id)).catch(() => {})
        await router.handleStore.delete(id).catch(() => {})
      }
      patch({ backendsConfig: next, backendsError: null })
      broadcastBackendsUpdated()
      return next
    })
  }

  const addBackend = (config: ExternalBackendConfig, opts: { setAsPrimary?: boolean } = {}) =>
    saveBackendsConfig((current) => {
      const filtered = current.backends.filter((b) => b.id !== config.id)
      return {
        ...current,
        defaultBackendId: opts.setAsPrimary ? config.id : current.defaultBackendId,
        backends: [...filtered, config],
      }
    })

  const updateBackend = (config: ExternalBackendConfig) =>
    saveBackendsConfig((current) => {
      const updated = { ...config, updatedAt: Date.now() }
      return {
        ...current,
        backends: current.backends.map((b) => (b.id === updated.id ? updated : b)),
      }
    })

  const removeBackend = async (backendId: string): Promise<BackendsConfig> => {
    const next = await saveBackendsConfig((current) => ({
      ...current,
      defaultBackendId: current.defaultBackendId === backendId ? FKN_BACKEND_ID : current.defaultBackendId,
      backends: current.backends.filter((b) => b.id !== backendId),
    }))
    await router.handleStore.delete(router.getLocalHandleKey(backendId)).catch(() => {})
    await router.handleStore.delete(backendId).catch(() => {})
    return next
  }

  const setDefaultBackend = (backendId: string) =>
    saveBackendsConfig((current) => {
      if (backendId !== FKN_BACKEND_ID && !current.backends.some((b) => b.id === backendId)) {
        throw new Error('Selected backend does not exist')
      }
      return { ...current, defaultBackendId: backendId }
    })

  const setBackendMirror = (backendId: string, mirror: boolean) =>
    saveBackendsConfig((current) => {
      if (backendId === FKN_BACKEND_ID) {
        return { ...current, fknMirror: mirror }
      }
      return {
        ...current,
        backends: current.backends.map((b) => (b.id === backendId ? { ...b, mirror, updatedAt: Date.now() } : b)),
      }
    })

  const syncPlaintextReplicaPaths = async (affectedFileIds: readonly string[]): Promise<void> => {
    const myGen = generation
    const tasks: Promise<void>[] = []
    for (const fileId of affectedFileIds) {
      if (myGen !== generation) return
      const currentEntries = snapshot.index.entries
      const entry = currentEntries[fileId]
      if (!entry || entry.kind !== 'file' || isEffectivelyTrashed(currentEntries, entry)) continue
      for (const replica of getFileReplicas(entry)) {
        if (replica.backendId === FKN_BACKEND_ID || replica.encrypted || replica.status !== 'ready') continue
        tasks.push(withBackendPathLock(replica.backendId, async () => {
          if (myGen !== generation) return
          const freshEntries = snapshot.index.entries
          const freshEntry = freshEntries[fileId]
          if (!freshEntry || freshEntry.kind !== 'file' || isEffectivelyTrashed(freshEntries, freshEntry)) return
          const freshReplica = getFileReplicas(freshEntry).find(
            (r) => r.backendId === replica.backendId && !r.encrypted && r.status === 'ready',
          )
          if (!freshReplica) return
          const targetRelPath = buildEntryRelativePath(freshEntries, freshEntry.parentId, freshEntry.name)
          const existing = collectBackendPlaintextLocators(snapshot.index, freshReplica.backendId, fileId)
          const prepared = await router.preparePlaintextMove(freshReplica, targetRelPath, existing)
          if (!prepared) return
          if (myGen !== generation) {
            await prepared.rollback()
            return
          }
          try {
            const committed = await upsertFileReplica(fileId, prepared.nextReplica)
            if (committed.applied) await prepared.commitCleanup()
            else if (await isReplicaUnreferencedRemote(prepared.nextReplica)) await prepared.rollback()
          } catch (error) {
            if (await isReplicaUnreferencedRemote(prepared.nextReplica)) {
              await prepared.rollback()
            }
            throw error
          }
        }))
      }
    }
    await Promise.all(tasks)
  }

  const isReplicaUnreferencedRemote = async (
    ref: { backendId: string, locator: string },
  ): Promise<boolean> => {
    const myGen = generation
    return withIndexLock(async () => {
      if (myGen !== generation) return false
      const read = await backend.readIndex().catch(() => null)
      if (myGen !== generation || !read) return false
      if (read.status === 'missing') return true
      if (read.status !== 'ok') return false
      return !collectReferencedReplicaKeys(read.index).has(replicaRefKey(ref.backendId, ref.locator))
    }).catch(() => false)
  }

  const recordPendingUpload = async (attachment: UploadAttachment): Promise<void> => {
    const accountName = snapshot.account?.name
    if (accountName === undefined) return
    await journal.put(accountName, attachment)
  }

  const discardUnreferencedUpload = async (
    target: string | { url: string, backendId?: string, locator?: string },
  ): Promise<void> => {
    const myGen = generation
    const ref = parseUploadTargetRef(target)
    const deleted = await withIndexLock(async () => {
      await journal.remove([ref.url]).catch(() => {})
      if (myGen !== generation) return false
      const read = await backend.readIndex()
      if (myGen !== generation) return false
      const canDelete = read.status === 'missing'
        || (read.status === 'ok' && !collectReferencedReplicaKeys(read.index).has(replicaRefKey(ref.backendId, ref.locator)))
      if (!canDelete) return false
      await router.deleteReplica(ref).catch(() => {})
      return true
    })
    if (deleted && myGen === generation && ref.backendId === FKN_BACKEND_ID) {
      void refreshQuota(myGen)
    }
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

  const renameEntry = async (id: string, nextName: string): Promise<void> => {
    const clean = nextName.trim()
    if (!clean) return
    const affectedFileIds = await mutateIndex<string[]>(
      (current, now) => {
        const existing = current.entries[id]
        if (!existing) return { next: current, result: [], skipped: true }
        const updated: DriveEntry = { ...existing, name: clean, updatedAt: now }
        const nextEntries = { ...current.entries, [id]: updated }
        const affected = collectSubtree(nextEntries, [id])
          .filter((e): e is DriveFileEntry => e.kind === 'file')
          .map((e) => e.id)
        return {
          next: { ...current, entries: nextEntries },
          result: affected,
        }
      },
      (persisted) =>
        persisted.tombstones?.[id] !== undefined
        || !persisted.entries[id]
        || persisted.entries[id]?.name === clean,
    )
    if (affectedFileIds.length > 0) await syncPlaintextReplicaPaths(affectedFileIds)
  }

  const moveEntries = async (ids: readonly string[], targetFolderId: string | null): Promise<void> => {
    const result = await mutateIndex<{ movedIds: string[], affectedFileIds: string[] }>(
      (current, now) => {
        const existingIds = ids.filter((id) => Boolean(current.entries[id]))
        if (existingIds.length === 0) {
          return { next: current, result: { movedIds: [], affectedFileIds: [] }, skipped: true }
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
        const affectedFileIds = collectSubtree(entries, movedIds)
          .filter((e): e is DriveFileEntry => e.kind === 'file')
          .map((e) => e.id)
        return {
          next: { ...current, entries },
          result: { movedIds, affectedFileIds },
          skipped: movedIds.length === 0,
        }
      },
      (persisted, res) =>
        res.movedIds.every(
          (id) => persisted.tombstones?.[id] !== undefined || persisted.entries[id]?.parentId === targetFolderId,
        ),
    )
    if (result.affectedFileIds.length > 0) await syncPlaintextReplicaPaths(result.affectedFileIds)
  }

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

  const restoreEntries = async (ids: readonly string[]): Promise<void> => {
    const { affectedFileIds } = await mutateIndex<{ restoredIds: string[], affectedFileIds: string[] }>(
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
        const affectedFileIds = restoredIds.length > 0
          ? collectSubtree(entries, restoredIds)
              .filter((e): e is DriveFileEntry => e.kind === 'file')
              .map((e) => e.id)
          : []
        return { next: { ...current, entries }, result: { restoredIds, affectedFileIds }, skipped: restoredIds.length === 0 }
      },
      (persisted, res) =>
        res.restoredIds.every(
          (id) =>
            persisted.tombstones?.[id] !== undefined
            || (persisted.entries[id] !== undefined && persisted.entries[id]?.trashedAt === undefined),
        ),
    )
    if (affectedFileIds.length > 0) await syncPlaintextReplicaPaths(affectedFileIds)
  }

  const deleteEntriesFromIndex = async (
    selectIds: (entries: Record<string, DriveEntry>) => readonly string[],
  ): Promise<void> => {
    const myGen = generation
    // Always remove entries from the sealed index BEFORE deleting remote objects so no broken rows remain.
    const { replicas } = await mutateIndex<{ removedIds: string[], replicas: Array<{ backendId: string, locator: string }> }>(
      (current, now) => {
        const targetIds = selectIds(current.entries)
        const subtree = collectSubtree(current.entries, targetIds)
        if (subtree.length === 0) {
          return { next: current, result: { removedIds: [], replicas: [] }, skipped: true }
        }
        const entries = { ...current.entries }
        const tombstones = { ...(current.tombstones ?? {}) }
        const removedIds: string[] = []
        const seenReplicas = new Set<string>()
        const replicasToRemove: Array<{ backendId: string, locator: string }> = []

        for (const node of subtree) {
          delete entries[node.id]
          tombstones[node.id] = now
          removedIds.push(node.id)
          if (node.kind === 'file') {
            for (const rep of getFileReplicas(node)) {
              if (!rep.locator) continue
              const rk = replicaRefKey(rep.backendId, rep.locator)
              if (seenReplicas.has(rk)) continue
              seenReplicas.add(rk)
              replicasToRemove.push({ backendId: rep.backendId, locator: rep.locator })
            }
            if (node.thumb) {
              const tk = replicaRefKey(FKN_BACKEND_ID, node.thumb.url)
              if (!seenReplicas.has(tk)) {
                seenReplicas.add(tk)
                replicasToRemove.push({ backendId: FKN_BACKEND_ID, locator: node.thumb.url })
              }
            }
          }
        }

        return {
          next: { ...current, entries, tombstones },
          result: { removedIds, replicas: replicasToRemove },
        }
      },
      (persisted, result) => result.removedIds.every((id) => !persisted.entries[id]),
    )

    if (myGen !== generation || replicas.length === 0) return
    await runInSeries(replicas, DELETE_CONCURRENCY, (rep) => router.deleteReplica(rep).catch(() => {}))
    if (myGen === generation && replicas.some((r) => r.backendId === FKN_BACKEND_ID)) {
      void refreshQuota(myGen)
    }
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

  const copyFileToFknAndShare = async (id: string): Promise<DriveFileEntry | null> => {
    const myGen = generation
    const entry = snapshot.index.entries[id]
    if (!entry || entry.kind !== 'file') return null
    if (getFknReplica(entry)) return markShared(id)

    const { readable } = await router.readFile(entry)
    if (myGen !== generation) throw new Error('Account changed during operation')

    const uploaded = await backend.putObject({ stream: readable.stream(), size: readable.size })
    if (myGen !== generation) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw new Error('Account changed during operation')
    }

    try {
      const committed = await mutateIndex<DriveFileEntry | null>(
        (current, now) => {
          const fresh = current.entries[id]
          if (!fresh || fresh.kind !== 'file') return { next: current, result: null, skipped: true }
          const existingFkn = getFknReplica(fresh)
          if (existingFkn) {
            const sharedEntry: DriveFileEntry = { ...fresh, shared: true, updatedAt: Math.max(now, fresh.updatedAt) }
            return { next: { ...current, entries: { ...current.entries, [id]: sharedEntry } }, result: sharedEntry }
          }
          const replicas = [...getFileReplicas(fresh)]
          const fknReplica: StorageReplica = {
            backendId: FKN_BACKEND_ID,
            locator: uploaded.url,
            key: uploaded.key,
            encrypted: true,
            storedSize: uploaded.size,
            status: 'ready',
            updatedAt: now,
          }
          const existingIdx = replicas.findIndex((r) => r.backendId === FKN_BACKEND_ID)
          if (existingIdx >= 0) replicas[existingIdx] = fknReplica
          else replicas.push(fknReplica)
          const nextEntry: DriveFileEntry = {
            ...fresh,
            replicas,
            shared: true,
            updatedAt: now,
          }
          return {
            next: { ...current, entries: { ...current.entries, [id]: nextEntry } },
            result: nextEntry,
          }
        },
        (persisted, res) => {
          if (!res) return true
          if (persisted.tombstones?.[id] !== undefined) return true
          const cur = persisted.entries[id]
          return Boolean(cur && cur.kind === 'file' && cur.shared && getFknReplica(cur))
        },
      )
      if (!committed || getFknReplica(committed)?.locator !== uploaded.url) {
        await backend.deleteObject(uploaded.url).catch(() => {})
      } else if (myGen === generation) {
        void refreshQuota(myGen)
      }
      return committed
    } catch (error) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw error
    }
  }

  const stopSharing = async (id: string): Promise<DriveFileEntry | null> => {
    const myGen = generation
    const entry = snapshot.index.entries[id]
    if (!entry || entry.kind !== 'file') return null
    const fknReplica = getFknReplica(entry)

    if (!fknReplica) {
      return mutateIndex(
        (current, now) => {
          const fresh = current.entries[id]
          if (!fresh || fresh.kind !== 'file' || !fresh.shared) return { next: current, result: null, skipped: true }
          const nextEntry: DriveFileEntry = { ...fresh, updatedAt: now }
          delete nextEntry.shared
          return { next: { ...current, entries: { ...current.entries, [id]: nextEntry } }, result: nextEntry }
        },
        (persisted, res) => !res || persisted.tombstones?.[id] !== undefined || !(persisted.entries[id] as DriveFileEntry | undefined)?.shared,
      )
    }

    const entryReplicas = getFileReplicas(entry)
    const primaryReplica = entryReplicas[0]
    const primaryReadyExternal = Boolean(
      primaryReplica && primaryReplica.backendId !== FKN_BACKEND_ID && primaryReplica.status === 'ready',
    )
    if (fknReplica && primaryReadyExternal && !snapshot.backendsConfig.fknMirror) {
      const { updated: removedShareEntry, removedFknUrl } = await mutateIndex<{
        updated: DriveFileEntry | null
        removedFknUrl: string | null
      }>(
        (current, now) => {
          const fresh = current.entries[id]
          if (!fresh || fresh.kind !== 'file') {
            return { next: current, result: { updated: null, removedFknUrl: null }, skipped: true }
          }
          const freshFkn = getFknReplica(fresh)
          const nextReplicas = getFileReplicas(fresh).filter((r) => r.backendId !== FKN_BACKEND_ID)
          const nextPrimary = nextReplicas[0]
          if (!nextPrimary || nextPrimary.backendId === FKN_BACKEND_ID || nextPrimary.status !== 'ready') {
            return { next: current, result: { updated: null, removedFknUrl: null }, skipped: true }
          }
          const nextEntry: DriveFileEntry = {
            ...fresh,
            url: makeExternalEntryUrl(nextPrimary.backendId, nextPrimary.locator),
            key: nextPrimary.key ?? '',
            backendId: nextPrimary.backendId,
            encrypted: nextPrimary.encrypted,
            replicas: nextReplicas,
            updatedAt: now,
          }
          delete nextEntry.shared
          return {
            next: { ...current, entries: { ...current.entries, [id]: nextEntry } },
            result: { updated: nextEntry, removedFknUrl: freshFkn?.locator ?? null },
          }
        },
        (persisted, res) =>
          !res.updated
          || persisted.tombstones?.[id] !== undefined
          || (() => {
            const cur = persisted.entries[id]
            return Boolean(cur && cur.kind === 'file' && !cur.shared && !getFknReplica(cur))
          })(),
      )
      if (removedShareEntry && removedFknUrl) {
        await backend.deleteObject(removedFknUrl).catch(() => {})
        if (myGen === generation) void refreshQuota(myGen)
      }
      return removedShareEntry
    }

    const { readable } = await router.readFile(entry)
    if (myGen !== generation) throw new Error('Account changed during operation')

    const uploaded = await backend.putObject({ stream: readable.stream(), size: readable.size })
    if (myGen !== generation) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw new Error('Account changed during operation')
    }

    let updated: DriveFileEntry | null = null
    let previousFknUrl: string | null = null
    try {
      const committed = await mutateIndex<{ updated: DriveFileEntry | null, previousUrl: string | null }>(
        (current, now) => {
          const fresh = current.entries[id]
          if (!fresh || fresh.kind !== 'file') {
            return { next: current, result: { updated: null, previousUrl: null }, skipped: true }
          }
          const prevFkn = getFknReplica(fresh)?.locator ?? (fresh.url.startsWith('https://cdn.fkn.app/') ? fresh.url : null)
          const existingReplicas = [...getFileReplicas(fresh)]
          const fknIdx = existingReplicas.findIndex((r) => r.backendId === FKN_BACKEND_ID)
          const nextFknReplica: StorageReplica = {
            backendId: FKN_BACKEND_ID,
            locator: uploaded.url,
            key: uploaded.key,
            encrypted: true,
            storedSize: uploaded.size,
            status: 'ready',
            updatedAt: now,
          }
          if (fknIdx >= 0) existingReplicas[fknIdx] = nextFknReplica
          else existingReplicas.unshift(nextFknReplica)

          const primary = existingReplicas[0] ?? nextFknReplica
          const nextEntry: DriveFileEntry = {
            ...fresh,
            url: primary.backendId === FKN_BACKEND_ID ? primary.locator : fresh.url,
            key: primary.backendId === FKN_BACKEND_ID ? (primary.key ?? '') : fresh.key,
            size: primary.backendId === FKN_BACKEND_ID ? uploaded.size : fresh.size,
            replicas: existingReplicas,
            updatedAt: now,
          }
          delete nextEntry.shared
          return {
            next: { ...current, entries: { ...current.entries, [id]: nextEntry } },
            result: { updated: nextEntry, previousUrl: prevFkn },
          }
        },
        (persisted, result) => {
          if (!result.updated) return true
          if (persisted.tombstones?.[result.updated.id] !== undefined) return true
          const cur = persisted.entries[result.updated.id]
          return Boolean(
            cur
            && cur.kind === 'file'
            && !cur.shared
            && getFknReplica(cur)?.locator === uploaded.url,
          )
        },
      )
      updated = committed.updated
      previousFknUrl = committed.previousUrl
    } catch (error) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      throw error
    }

    if (!updated) {
      await backend.deleteObject(uploaded.url).catch(() => {})
      return null
    }
    if (previousFknUrl && previousFknUrl !== uploaded.url) {
      await backend.deleteObject(previousFknUrl).catch(() => {})
    }
    if (myGen === generation) void refreshQuota(myGen)
    return updated
  }

  const syncMirrors = async (
    targetBackendId?: string,
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ synced: number, failed: number }> => {
    const myGen = generation
    const config = snapshot.backendsConfig
    const targetIds = targetBackendId
      ? [targetBackendId]
      : [
          ...(config.fknMirror ? [FKN_BACKEND_ID] : []),
          ...config.backends.filter((b) => b.mirror).map((b) => b.id),
        ]
    if (targetIds.length === 0) return { synced: 0, failed: 0 }

    const entries = snapshot.index.entries
    const jobs: Array<{ file: DriveFileEntry, targetId: string }> = []
    for (const entry of Object.values(entries)) {
      if (entry.kind !== 'file' || isEffectivelyTrashed(entries, entry)) continue
      const existingReplicas = getFileReplicas(entry)
      for (const targetId of targetIds) {
        const hasReady = existingReplicas.some((r) => r.backendId === targetId && r.status === 'ready')
        if (!hasReady) jobs.push({ file: entry, targetId })
      }
    }

    let synced = 0
    let failed = 0
    let done = 0
    onProgress?.(0, jobs.length)

    for (const job of jobs) {
      if (myGen !== generation) break
      const currentEntries = snapshot.index.entries
      const freshFile = currentEntries[job.file.id]
      if (!freshFile || freshFile.kind !== 'file' || isEffectivelyTrashed(currentEntries, freshFile)) {
        done++
        onProgress?.(done, jobs.length)
        continue
      }
      if (getFileReplicas(freshFile).some((r) => r.backendId === job.targetId && r.status === 'ready')) {
        done++
        onProgress?.(done, jobs.length)
        continue
      }
      const relativePath = buildEntryRelativePath(currentEntries, freshFile.parentId, freshFile.name)
      const targetCfg = snapshot.backendsConfig.backends.find((b) => b.id === job.targetId)
      const encrypted = job.targetId === FKN_BACKEND_ID ? true : (targetCfg?.encrypted ?? true)

      try {
        const existingLocators = collectBackendPlaintextLocators(snapshot.index, job.targetId, freshFile.id)
        const replica = await router.copyFileToBackend(freshFile, job.targetId, relativePath, existingLocators)
        if (myGen !== generation) {
          await router.deleteReplica(replica).catch(() => {})
          break
        }
        try {
          const committed = await upsertFileReplica(freshFile.id, replica, { onlyIfMissingReady: true })
          if (!committed.applied) {
            await discardUnreferencedUpload({
              url: replica.backendId === FKN_BACKEND_ID
                ? replica.locator
                : makeExternalEntryUrl(replica.backendId, replica.locator),
              backendId: replica.backendId,
              locator: replica.locator,
            }).catch(() => {})
          } else {
            synced++
          }
        } catch (upsertErr) {
          await discardUnreferencedUpload({
            url: replica.backendId === FKN_BACKEND_ID
              ? replica.locator
              : makeExternalEntryUrl(replica.backendId, replica.locator),
            backendId: replica.backendId,
            locator: replica.locator,
          }).catch(() => {})
          throw upsertErr
        }
      } catch (err) {
        failed++
        if (myGen === generation) {
          await upsertFileReplica(freshFile.id, {
            backendId: job.targetId,
            locator: '',
            encrypted,
            status: 'error',
            error: err instanceof Error ? err.message : 'Mirror sync failed',
            updatedAt: Date.now(),
          }).catch(() => {})
        }
      }
      done++
      onProgress?.(done, jobs.length)
    }

    return { synced, failed }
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
        const fknRefs = new Set<string>()
        for (const entry of Object.values(read.index.entries)) {
          if (entry.kind !== 'file') continue
          for (const rep of getFileReplicas(entry)) {
            if (rep.backendId === FKN_BACKEND_ID && rep.locator) fknRefs.add(rep.locator)
          }
          if (entry.thumb) fknRefs.add(entry.thumb.url)
        }
        return {
          allowedUrls: urls.filter((url) => !fknRefs.has(url)),
          referenced: fknRefs,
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
      if (backend.removeBackendsConfig) {
        await backend.removeBackendsConfig()
      } else {
        await backend.writeBackendsConfig(encodeBackendsConfig(createDefaultBackendsConfig()))
      }
      router.clearCache()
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
    router.setAccountScope(null)
    router.clearCache()
    for (const cb of accountResetListeners) cb()
    await load(generation)
  }

  return {
    getSnapshot: () => snapshot,
    getGeneration: () => generation,
    getRouter: () => router,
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
    resetBackendsConfig,
    addBackend,
    updateBackend,
    removeBackend,
    setDefaultBackend,
    setBackendMirror,
    syncMirrors,
    upsertFileReplica,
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
    copyFileToFknAndShare,
    stopSharing,
    scanOrphans,
    deleteOrphans,
    wipeRetiredStorage,
  }
}

export type DriveStore = ReturnType<typeof createDriveStore>
