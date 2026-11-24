import { isHourlyRateLimitError, isStorageQuotaError, isStorageTooManyError } from './backend'
import type { DriveStore, UploadAttachment } from './store'
import { countStoredObjects, guessMimeFromName } from './tree'
import type { DriveBackend } from './types'

export type UploadItemStatus = 'queued' | 'uploading' | 'committing' | 'done' | 'error' | 'cancelled'

export type UploadItem = {
  id: string
  name: string
  size: number
  loaded: number
  mime: string
  parentId: string | null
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

const isIgnoredFileName = (name: string): boolean => IGNORED_FILES.has(name.toLowerCase())

type PendingEntry = {
  item: UploadItem
  file: File
  controller?: AbortController
}

type PendingCommit = {
  itemId: string
  attachment: UploadAttachment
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

export const createUploadQueue = (backend: DriveBackend, store: DriveStore) => {
  const records = new Map<string, PendingEntry>()
  const commitBuffer: PendingCommit[] = []
  let pausedReason: UploadPauseReason = null
  let activeCount = 0
  let commitTimer: ReturnType<typeof setTimeout> | null = null
  let committing = Promise.resolve()
  let snapshot: UploadQueueSnapshot = { items: [], pausedReason: null }
  const listeners = new Set<() => void>()

  const updateBeforeUnload = () => {
    if (typeof window === 'undefined') return
    const active = Array.from(records.values()).some(
      (r) => r.item.status === 'queued' || r.item.status === 'uploading' || r.item.status === 'committing',
    )
    window.onbeforeunload = active ? (e) => { e.preventDefault() } : null
  }

  const emit = () => {
    snapshot = {
      items: Array.from(records.values(), (r) => ({ ...r.item })),
      pausedReason,
    }
    updateBeforeUnload()
    for (const listener of listeners) listener()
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
      if (expectedGen !== store.getGeneration()) return
      try {
        await store.attachUploadedFiles(batch.map((b) => b.attachment))
        if (expectedGen !== store.getGeneration()) return
        for (const entry of batch) {
          const rec = records.get(entry.itemId)
          if (rec && rec.item.status === 'committing') rec.item.status = 'done'
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to save file metadata'
        for (const entry of batch) {
          const rec = records.get(entry.itemId)
          if (rec) {
            rec.item.status = 'error'
            rec.item.error = message
          }
        }
      }
      emit()
    })
    return committing
  }

  const scheduleCommit = (itemId: string, attachment: UploadAttachment) => {
    commitBuffer.push({ itemId, attachment })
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
      const next = Array.from(records.values()).find((r) => r.item.status === 'queued')
      if (!next) break
      activeCount++
      void runOne(next)
    }
    if (activeCount === 0 && commitBuffer.length > 0) {
      void flushCommits()
    }
  }

  const runOne = async (entry: PendingEntry) => {
    const startGen = store.getGeneration()
    const controller = new AbortController()
    entry.controller = controller
    entry.item.status = 'uploading'
    entry.item.error = undefined
    emit()

    try {
      const putRes = await backend.putObject(entry.file, {
        signal: controller.signal,
        onProgress: ({ loaded }) => {
          if (entry.item.status !== 'uploading') return
          entry.item.loaded = loaded
          emit()
        },
      })

      if (startGen !== store.getGeneration()) {
        await backend.deleteObject(putRes.url).catch(() => {})
        return
      }

      if (controller.signal.aborted) {
        await backend.deleteObject(putRes.url).catch(() => {})
        entry.item.status = 'cancelled'
        emit()
        return
      }

      entry.item.loaded = entry.item.size
      entry.item.status = 'committing'
      emit()

      scheduleCommit(entry.item.id, {
        parentId: entry.item.parentId,
        name: entry.item.name,
        mime: entry.item.mime,
        size: putRes.size,
        url: putRes.url,
        key: putRes.key,
        createdAt: putRes.created,
      })
    } catch (error) {
      if (startGen !== store.getGeneration()) return
      if (controller.signal.aborted) {
        entry.item.status = 'cancelled'
      } else if (isStorageQuotaError(error)) {
        entry.item.status = 'queued'
        entry.item.loaded = 0
        pausedReason = 'quota'
      } else if (isStorageTooManyError(error)) {
        const count = countStoredObjects(store.getSnapshot().index)
        entry.item.status = 'queued'
        entry.item.loaded = 0
        pausedReason = isHourlyRateLimitError(error, count) ? 'rate-limit' : 'object-cap'
      } else {
        entry.item.status = 'error'
        entry.item.error = error instanceof Error ? error.message : 'Upload failed'
      }
      emit()
    } finally {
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
    commitBuffer.length = 0
    for (const rec of records.values()) rec.controller?.abort()
    records.clear()
    pausedReason = null
    emit()
  })

  const enqueueFiles = (files: readonly File[], parentId: string | null) => {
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
          status: 'queued',
        },
        file,
      })
    }
    emit()
    pump()
  }

  const enqueueRelativeFiles = async (inputs: readonly RelativeFileInput[], rootParentId: string | null) => {
    const resolvedDirs = new Set<string>()
    for (const { file, relativePath } of inputs) {
      if (isIgnoredFileName(file.name)) continue
      const parts = relativePath.split('/').filter(Boolean)
      const dirKey = parts.length > 1 ? parts.slice(0, -1).join('/') : ''
      if (dirKey) resolvedDirs.add(dirKey)
    }

    const dirCache = resolvedDirs.size > 0
      ? await store.ensureFolderPaths(Array.from(resolvedDirs).sort().map((d) => d.split('/')), rootParentId)
      : new Map<string, string | null>()
    dirCache.set('', rootParentId)

    for (const { file, relativePath } of inputs) {
      if (isIgnoredFileName(file.name)) continue
      const parts = relativePath.split('/').filter(Boolean)
      const dirKey = parts.length > 1 ? parts.slice(0, -1).join('/') : ''
      const fileName = parts[parts.length - 1] ?? file.name
      const id = crypto.randomUUID()
      records.set(id, {
        item: {
          id,
          name: fileName,
          size: file.size,
          loaded: 0,
          mime: guessMimeFromName(fileName, file.type),
          parentId: dirCache.get(dirKey) ?? rootParentId,
          status: 'queued',
        },
        file,
      })
    }
    emit()
    pump()
  }

  const cancelItem = (id: string) => {
    const rec = records.get(id)
    if (!rec) return
    if (rec.item.status === 'queued') {
      rec.item.status = 'cancelled'
      emit()
      return
    }
    rec.controller?.abort()
  }

  const retryItem = (id: string) => {
    const rec = records.get(id)
    if (!rec || (rec.item.status !== 'error' && rec.item.status !== 'cancelled')) return
    rec.item.status = 'queued'
    rec.item.loaded = 0
    rec.item.error = undefined
    pausedReason = null
    emit()
    pump()
  }

  const resume = () => {
    pausedReason = null
    emit()
    pump()
  }

  const clearFinished = () => {
    for (const [id, rec] of records.entries()) {
      if (rec.item.status === 'done' || rec.item.status === 'cancelled' || rec.item.status === 'error') {
        records.delete(id)
      }
    }
    emit()
  }

  const flush = () => flushCommits()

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
