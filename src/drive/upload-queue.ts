import { isHourlyRateLimitError, isStorageQuotaError, isStorageTooManyError } from './backend'
import { getFileReplicas, replicaRefKey } from './index-codec'
import { buildEntryRelativePath, collectBackendPlaintextLocators, type StorageRouter } from './storage-router'
import type { DriveStore, UploadAttachment } from './store'
import { countStoredObjects, guessMimeFromName } from './tree'
import { FKN_BACKEND_ID, type DriveBackend, type StorageReplica } from './types'

export type UploadItemStatus = 'queued' | 'uploading' | 'committing' | 'mirroring' | 'done' | 'error' | 'cancelled'

export type UploadItem = {
  id: string
  name: string
  size: number
  loaded: number
  mime: string
  parentId: string | null
  backendId: string
  status: UploadItemStatus
  error?: string
}

export type UploadPauseReason = 'rate-limit' | 'object-cap' | 'quota' | null

export type UploadQueueSnapshot = {
  items: UploadItem[]
  pausedReason: UploadPauseReason
}

export type RelativeFileInput = {
  file: File
  relativePath: string
}

const IGNORED_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])
const MAX_CONCURRENCY = 3
const BATCH_COMMIT_SIZE = 5
const BATCH_COMMIT_MS = 2_000
const PROGRESS_EMIT_MS = 100
const DEFAULT_RATE_LIMIT_RETRY_MS = 5 * 60_000

const isIgnoredFileName = (name: string): boolean => IGNORED_FILES.has(name.toLowerCase())

type PendingEntry = {
  item: UploadItem
  file: File
  controller?: AbortController
  pendingAttachment?: UploadAttachment
  releaseReservation?: () => void
}

type PendingCommit = {
  itemId: string
  file: File
  attachment: UploadAttachment
  releaseReservation: () => void
}

const readAllDirectoryEntries = async (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> => {
  const all: FileSystemEntry[] = []
  // Chromium returns at most 100 entries per readEntries() call, so keep reading until empty.
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (batch.length === 0) break
    all.push(...batch)
  }
  return all
}

const walkFileSystemEntry = async (entry: FileSystemEntry, prefix: string, out: RelativeFileInput[]): Promise<void> => {
  if (entry.isFile) {
    if (isIgnoredFileName(entry.name)) return
    const fileEntry = entry as FileSystemFileEntry
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject)
    })
    out.push({ file, relativePath: prefix ? `${prefix}/${entry.name}` : entry.name })
    return
  }
  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry
    const children = await readAllDirectoryEntries(dirEntry.createReader())
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
    for (const child of children) await walkFileSystemEntry(child, nextPrefix, out)
  }
}

export const extractDroppedFiles = async (dataTransfer: DataTransfer): Promise<RelativeFileInput[]> => {
  const items = Array.from(dataTransfer.items ?? [])
  const fsEntries = items
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null)

  if (fsEntries.length > 0) {
    const out: RelativeFileInput[] = []
    for (const entry of fsEntries) await walkFileSystemEntry(entry, '', out)
    return out
  }

  return Array.from(dataTransfer.files ?? [])
    .filter((file) => !isIgnoredFileName(file.name))
    .map((file) => ({
      file,
      relativePath: file.webkitRelativePath || file.name,
    }))
}

export const createUploadQueue = (
  _backend: DriveBackend,
  store: DriveStore,
  options: { rateLimitRetryMs?: number, router?: StorageRouter } = {},
) => {
  const rateLimitRetryMs = options.rateLimitRetryMs ?? DEFAULT_RATE_LIMIT_RETRY_MS
  const router = options.router ?? store.getRouter()
  const records = new Map<string, PendingEntry>()
  const commitBuffer: PendingCommit[] = []
  const inFlightUploads = new Set<Promise<void>>()
  let queuedIds: string[] = []
  let queueHead = 0
  let pausedReason: UploadPauseReason = null
  let activeCount = 0
  let commitTimer: ReturnType<typeof setTimeout> | null = null
  let progressTimer: ReturnType<typeof setTimeout> | null = null
  let rateLimitTimer: ReturnType<typeof setTimeout> | null = null
  let committing = Promise.resolve()
  let mirrorChain = Promise.resolve()
  let snapshot: UploadQueueSnapshot = { items: [], pausedReason: null }
  const listeners = new Set<() => void>()

  const updateBeforeUnload = () => {
    if (typeof window === 'undefined') return
    const active = Array.from(records.values()).some(
      (r) =>
        r.item.status === 'queued'
        || r.item.status === 'uploading'
        || r.item.status === 'committing'
        || r.item.status === 'mirroring',
    )
    window.onbeforeunload = active ? (e) => { e.preventDefault() } : null
  }

  const emitNow = () => {
    if (progressTimer) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    snapshot = {
      items: Array.from(records.values(), (r) => ({ ...r.item })),
      pausedReason,
    }
    updateBeforeUnload()
    for (const listener of listeners) listener()
  }

  const emitProgress = () => {
    if (progressTimer) return
    progressTimer = setTimeout(() => {
      progressTimer = null
      emitNow()
    }, PROGRESS_EMIT_MS)
  }

  const enqueueWaiting = (id: string) => {
    queuedIds.push(id)
  }

  const dequeueWaiting = (): PendingEntry | undefined => {
    while (queueHead < queuedIds.length) {
      const id = queuedIds[queueHead++]
      if (queueHead > 256 && queueHead * 2 >= queuedIds.length) {
        queuedIds = queuedIds.slice(queueHead)
        queueHead = 0
      }
      if (!id) continue
      const entry = records.get(id)
      if (entry && entry.item.status === 'queued') return entry
    }
    if (queueHead > 0) {
      queuedIds = []
      queueHead = 0
    }
    return undefined
  }

  const clearRateLimitTimer = () => {
    if (rateLimitTimer) {
      clearTimeout(rateLimitTimer)
      rateLimitTimer = null
    }
  }

  const scheduleRateLimitResume = () => {
    if (rateLimitTimer) return
    rateLimitTimer = setTimeout(() => {
      rateLimitTimer = null
      if (pausedReason === 'rate-limit') resume()
    }, rateLimitRetryMs)
  }

  const mirrorBatchFiles = async (
    items: readonly { rec: PendingEntry | undefined, committedId: string, relativePath: string }[],
    expectedGen: number,
  ) => {
    for (const { rec, committedId, relativePath } of items) {
      if (expectedGen !== store.getGeneration() || !rec) continue
      const primaryId = rec.pendingAttachment?.backendId ?? rec.item.backendId ?? FKN_BACKEND_ID
      const mirrorTargets = router.getMirrorTargets(primaryId)
      if (mirrorTargets.length === 0) {
        rec.pendingAttachment = undefined
        if (rec.item.status === 'committing' || rec.item.status === 'mirroring') {
          rec.item.status = 'done'
        }
        continue
      }

      rec.pendingAttachment = undefined
      if (rec.item.status === 'committing') {
        rec.item.status = 'mirroring'
        emitNow()
      }

      for (const targetId of mirrorTargets) {
        if (expectedGen !== store.getGeneration()) break
        const targetCfg = router.getConfig().backends.find((b) => b.id === targetId)
        const targetEncrypted = targetId === FKN_BACKEND_ID ? true : (targetCfg?.encrypted ?? true)
        try {
          const existing = collectBackendPlaintextLocators(store.getSnapshot().index, targetId, committedId)
          const uploaded = await router.uploadToBackend(
            targetId,
            rec.file,
            { relativePath, mime: rec.item.mime, existingLocators: existing },
          )
          if (expectedGen !== store.getGeneration()) {
            await router.deleteReplica(uploaded.replica).catch(() => {})
            break
          }
          try {
            const upserted = await store.upsertFileReplica(committedId, uploaded.replica, { onlyIfMissingReady: true })
            if (!upserted.applied) {
              await store.discardUnreferencedUpload({
                url: uploaded.url,
                backendId: uploaded.replica.backendId,
                locator: uploaded.replica.locator,
              }).catch(() => {})
            }
          } catch (upsertErr) {
            await store.discardUnreferencedUpload({
              url: uploaded.url,
              backendId: uploaded.replica.backendId,
              locator: uploaded.replica.locator,
            }).catch(() => {})
            throw upsertErr
          }
        } catch (err) {
          if (expectedGen !== store.getGeneration()) break
          const failedReplica: StorageReplica = {
            backendId: targetId,
            locator: '',
            encrypted: targetEncrypted,
            status: 'error',
            error: err instanceof Error ? err.message : 'Mirror upload failed',
            updatedAt: Date.now(),
          }
          await store.upsertFileReplica(committedId, failedReplica).catch(() => {})
        }
      }

      if (rec.item.status === 'mirroring') {
        rec.item.status = 'done'
      }
    }
    emitNow()
  }

  const flushCommits = (): Promise<void> => {
    if (commitTimer) {
      clearTimeout(commitTimer)
      commitTimer = null
    }
    const batch = commitBuffer.splice(0, commitBuffer.length)
    if (batch.length === 0) return committing

    const expectedGen = store.getGeneration()
    committing = committing.then(async () => {
      if (expectedGen !== store.getGeneration()) {
        for (const entry of batch) entry.releaseReservation()
        return
      }
      try {
        const committed = await store.attachUploadedFiles(batch.map((b) => b.attachment))
        for (const entry of batch) {
          entry.releaseReservation()
          const rec = records.get(entry.itemId)
          if (rec) rec.releaseReservation = undefined
        }
        if (expectedGen !== store.getGeneration()) return

        const byLocator = new Map<string, { id: string, relativePath: string }>()
        const currentEntries = store.getSnapshot().index.entries
        for (const entry of Object.values(currentEntries)) {
          if (entry.kind !== 'file') continue
          const rel = buildEntryRelativePath(currentEntries, entry.parentId, entry.name)
          for (const rep of getFileReplicas(entry)) {
            if (!rep.locator) continue
            byLocator.set(replicaRefKey(rep.backendId, rep.locator), { id: entry.id, relativePath: rel })
          }
        }
        for (const entry of committed) {
          const rep = entry.replicas?.[0]
          const rk = replicaRefKey(rep?.backendId ?? entry.backendId ?? FKN_BACKEND_ID, rep?.locator ?? entry.url)
          if (!byLocator.has(rk)) {
            byLocator.set(rk, {
              id: entry.id,
              relativePath: buildEntryRelativePath(currentEntries, entry.parentId, entry.name),
            })
          }
        }

        const toMirror: Array<{ rec: PendingEntry | undefined, committedId: string, relativePath: string }> = []
        for (const b of batch) {
          const rec = records.get(b.itemId)
          const bid = b.attachment.backendId ?? FKN_BACKEND_ID
          const loc = b.attachment.locator ?? b.attachment.url
          const match = byLocator.get(replicaRefKey(bid, loc))
          if (match) {
            toMirror.push({ rec, committedId: match.id, relativePath: match.relativePath })
          } else if (rec) {
            rec.item.status = 'error'
            rec.item.error = 'Upload was not recorded in Drive index'
          }
        }

        if (toMirror.length > 0) {
          const itemsWithMirrors = toMirror.filter(({ rec }) => {
            if (!rec) return false
            const primaryId = rec.pendingAttachment?.backendId ?? rec.item.backendId ?? FKN_BACKEND_ID
            return router.getMirrorTargets(primaryId).length > 0
          })
          const directDone = toMirror.filter(({ rec }) => !itemsWithMirrors.some((m) => m.rec === rec))
          for (const { rec } of directDone) {
            if (!rec) continue
            rec.pendingAttachment = undefined
            if (rec.item.status === 'committing') rec.item.status = 'done'
          }
          if (itemsWithMirrors.length > 0) {
            for (const { rec } of itemsWithMirrors) {
              if (!rec) continue
              rec.pendingAttachment = undefined
              if (rec.item.status === 'committing') rec.item.status = 'mirroring'
            }
            mirrorChain = mirrorChain.then(() => mirrorBatchFiles(itemsWithMirrors, expectedGen))
          }
        }
      } catch (error) {
        if (expectedGen !== store.getGeneration()) {
          for (const entry of batch) {
            entry.releaseReservation()
            const rec = records.get(entry.itemId)
            if (rec) rec.releaseReservation = undefined
          }
          return
        }
        const message = error instanceof Error ? error.message : 'Failed to save file metadata'
        for (const entry of batch) {
          const rec = records.get(entry.itemId)
          if (rec) {
            rec.item.status = 'error'
            rec.item.error = message
          }
        }
      }
      emitNow()
    })
    return committing
  }

  const scheduleCommit = (itemId: string, file: File, attachment: UploadAttachment, releaseReservation: () => void) => {
    if (commitBuffer.some((c) => c.itemId === itemId)) return
    commitBuffer.push({ itemId, file, attachment, releaseReservation })
    if (commitBuffer.length >= BATCH_COMMIT_SIZE) {
      void flushCommits()
      return
    }
    if (!commitTimer) {
      commitTimer = setTimeout(() => { void flushCommits() }, BATCH_COMMIT_MS)
    }
  }

  const pump = () => {
    if (pausedReason !== null) return
    while (activeCount < MAX_CONCURRENCY) {
      const next = dequeueWaiting()
      if (!next) break
      activeCount++
      const task = runOne(next).finally(() => { inFlightUploads.delete(task) })
      inFlightUploads.add(task)
    }
    if (activeCount === 0 && commitBuffer.length > 0) {
      void flushCommits()
    }
  }

  const runOne = async (entry: PendingEntry) => {
    const startGen = store.getGeneration()
    const snapBefore = store.getSnapshot()
    if (snapBefore.backendsError) {
      entry.item.status = 'error'
      entry.item.error = 'Storage settings could not be verified. Check Storage before uploading.'
      emitNow()
      activeCount--
      pump()
      return
    }
    const controller = new AbortController()
    entry.controller = controller
    const primaryId = router.getPrimaryBackendId()
    entry.item.backendId = primaryId
    entry.item.status = 'uploading'
    entry.item.error = undefined
    emitNow()

    const relativePath = buildEntryRelativePath(
      snapBefore.index.entries,
      entry.item.parentId,
      entry.item.name,
    )
    const existing = collectBackendPlaintextLocators(snapBefore.index, primaryId)
    const reservation = router.reservePlaintextLocator(primaryId, relativePath, existing)
    let handedOff = false

    try {
      const uploaded = await router.uploadToBackend(
        primaryId,
        entry.file,
        {
          relativePath,
          mime: entry.item.mime,
          existingLocators: existing,
          reservedLocator: reservation.locator || undefined,
        },
        {
          signal: controller.signal,
          onProgress: ({ loaded }) => {
            if (entry.item.status !== 'uploading') return
            entry.item.loaded = loaded
            emitProgress()
          },
        },
      )

      if (startGen !== store.getGeneration()) {
        await router.deleteReplica(uploaded.replica).catch(() => {})
        return
      }

      if (controller.signal.aborted) {
        await router.deleteReplica(uploaded.replica).catch(() => {})
        entry.item.status = 'cancelled'
        emitNow()
        return
      }

      const attachment: UploadAttachment = {
        parentId: entry.item.parentId,
        name: entry.item.name,
        mime: entry.item.mime,
        size: uploaded.size,
        url: uploaded.url,
        key: uploaded.key,
        createdAt: uploaded.replica.updatedAt,
        backendId: uploaded.replica.backendId,
        locator: uploaded.replica.locator,
        encrypted: uploaded.replica.encrypted,
        storedSize: uploaded.replica.storedSize,
      }
      entry.pendingAttachment = attachment
      await store.recordPendingUpload(attachment).catch(() => {})

      if (startGen !== store.getGeneration()) return
      if (controller.signal.aborted) {
        entry.pendingAttachment = undefined
        await store.discardUnreferencedUpload(attachment).catch(() => {})
        entry.item.status = 'cancelled'
        emitNow()
        return
      }

      entry.item.loaded = entry.item.size
      entry.item.status = 'committing'
      entry.releaseReservation = reservation.release
      handedOff = true
      emitNow()

      scheduleCommit(entry.item.id, entry.file, attachment, reservation.release)
    } catch (error) {
      if (startGen !== store.getGeneration()) return
      if (controller.signal.aborted) {
        entry.item.status = 'cancelled'
      } else if (primaryId === FKN_BACKEND_ID && isStorageQuotaError(error)) {
        entry.item.status = 'queued'
        entry.item.loaded = 0
        pausedReason = 'quota'
        enqueueWaiting(entry.item.id)
      } else if (primaryId === FKN_BACKEND_ID && isStorageTooManyError(error)) {
        const snap = store.getSnapshot()
        const count = countStoredObjects(snap.index)
        entry.item.status = 'queued'
        entry.item.loaded = 0
        enqueueWaiting(entry.item.id)
        if (isHourlyRateLimitError(error, count, snap.quota)) {
          pausedReason = 'rate-limit'
          scheduleRateLimitResume()
        } else {
          pausedReason = 'object-cap'
        }
      } else {
        entry.item.status = 'error'
        entry.item.error = error instanceof Error ? error.message : 'Upload failed'
      }
      emitNow()
    } finally {
      if (!handedOff) reservation.release()
      entry.controller = undefined
      activeCount--
      pump()
    }
  }

  store.onAccountReset(() => {
    if (commitTimer) {
      clearTimeout(commitTimer)
      commitTimer = null
    }
    if (progressTimer) {
      clearTimeout(progressTimer)
      progressTimer = null
    }
    clearRateLimitTimer()
    for (const c of commitBuffer) c.releaseReservation()
    commitBuffer.length = 0
    queuedIds = []
    queueHead = 0
    for (const rec of records.values()) {
      rec.releaseReservation?.()
      rec.releaseReservation = undefined
      rec.controller?.abort()
    }
    records.clear()
    pausedReason = null
    emitNow()
  })

  const enqueueFiles = (files: readonly File[], parentId: string | null) => {
    const primaryId = router.getPrimaryBackendId()
    for (const file of files) {
      if (isIgnoredFileName(file.name)) continue
      const id = crypto.randomUUID()
      records.set(id, {
        item: {
          id,
          name: file.name,
          size: file.size,
          loaded: 0,
          mime: guessMimeFromName(file.name, file.type),
          parentId,
          backendId: primaryId,
          status: 'queued',
        },
        file,
      })
      enqueueWaiting(id)
    }
    emitNow()
    pump()
  }

  const enqueueRelativeFiles = async (inputs: readonly RelativeFileInput[], rootParentId: string | null) => {
    const resolvedDirs = new Set<string>()
    const cleanDirKey = (relativePath: string): { dirKey: string, fileName: string, fallbackName: string } => {
      const parts = relativePath.split('/').filter(Boolean)
      const dirParts = parts.slice(0, -1).map((seg) => seg.trim()).filter(Boolean)
      const last = (parts[parts.length - 1] ?? '').trim()
      return {
        dirKey: dirParts.join('/'),
        fileName: last,
        fallbackName: parts.join('/'),
      }
    }

    for (const { file, relativePath } of inputs) {
      if (isIgnoredFileName(file.name)) continue
      const { dirKey } = cleanDirKey(relativePath)
      if (dirKey) resolvedDirs.add(dirKey)
    }

    const dirCache = resolvedDirs.size > 0
      ? await store.ensureFolderPaths(Array.from(resolvedDirs).sort().map((d) => d.split('/')), rootParentId)
      : new Map<string, string | null>()
    dirCache.set('', rootParentId)

    const primaryId = router.getPrimaryBackendId()
    for (const { file, relativePath } of inputs) {
      if (isIgnoredFileName(file.name)) continue
      const { dirKey, fileName } = cleanDirKey(relativePath)
      const cleanFileName = fileName || file.name
      const id = crypto.randomUUID()
      records.set(id, {
        item: {
          id,
          name: cleanFileName,
          size: file.size,
          loaded: 0,
          mime: guessMimeFromName(cleanFileName, file.type),
          parentId: dirCache.get(dirKey) ?? rootParentId,
          backendId: primaryId,
          status: 'queued',
        },
        file,
      })
      enqueueWaiting(id)
    }
    emitNow()
    pump()
  }

  const cancelItem = (id: string) => {
    const rec = records.get(id)
    if (!rec) return
    if (rec.item.status === 'queued') {
      rec.item.status = 'cancelled'
      emitNow()
      return
    }
    rec.controller?.abort()
  }

  const retryItem = (id: string) => {
    const rec = records.get(id)
    if (!rec || (rec.item.status !== 'error' && rec.item.status !== 'cancelled')) return
    rec.item.error = undefined
    clearRateLimitTimer()
    pausedReason = null
    if (rec.pendingAttachment) {
      rec.item.status = 'committing'
      rec.item.loaded = rec.item.size
      emitNow()
      scheduleCommit(rec.item.id, rec.file, rec.pendingAttachment, rec.releaseReservation ?? (() => {}))
      if (activeCount === 0) void flushCommits()
      return
    }
    rec.item.status = 'queued'
    rec.item.loaded = 0
    enqueueWaiting(id)
    emitNow()
    pump()
  }

  const resume = () => {
    clearRateLimitTimer()
    pausedReason = null
    emitNow()
    pump()
  }

  const clearFinished = () => {
    for (const [id, rec] of records.entries()) {
      if (rec.item.status === 'done' || rec.item.status === 'cancelled' || rec.item.status === 'error') {
        rec.releaseReservation?.()
        rec.releaseReservation = undefined
        if ((rec.item.status === 'error' || rec.item.status === 'cancelled') && rec.pendingAttachment) {
          void store.discardUnreferencedUpload(rec.pendingAttachment).catch(() => {})
        }
        records.delete(id)
      }
    }
    emitNow()
  }

  const flush = async (): Promise<void> => {
    while (inFlightUploads.size > 0 || commitBuffer.length > 0) {
      if (inFlightUploads.size > 0) {
        await Promise.allSettled(Array.from(inFlightUploads))
      }
      await flushCommits()
    }
    await committing
    await mirrorChain
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    enqueueFiles,
    enqueueRelativeFiles,
    cancelItem,
    retryItem,
    resume,
    clearFinished,
    flush,
  }
}

export type UploadQueue = ReturnType<typeof createUploadQueue>
