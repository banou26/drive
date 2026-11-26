import { showSaveFilePicker } from '@banou/ponyfill'

import type { DriveBackend, DriveEntry, DriveFileEntry, StoredReadable } from './types'
import { openStreamSink, type Sink } from './stream-download'
import { collectSubtree, deduplicateZipPaths, isEffectivelyTrashed } from './tree'
import { writeZip, type ZipEntry } from './zip'

const MAX_BUFFERED_BYTES = 512 * 1024 * 1024

export const isDownloadCancelled = (error: unknown): boolean =>
  (error as { name?: string } | null)?.name === 'AbortError'

const triggerAnchorDownload = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Open a download sink synchronously from a click handler before awaiting remote data, preserving
 * transient user activation for `showSaveFilePicker` when no Service Worker controller is active.
 */
export const openDownloadSink = async (
  suggestedName: string,
  options: { contentLength?: number, totalBytes?: number } = {},
): Promise<Sink> => {
  const { contentLength = 0, totalBytes = 0 } = options

  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    const streamed = await openStreamSink(suggestedName, contentLength)
    if (streamed) return streamed
  }

  try {
    const handle = await showSaveFilePicker({ suggestedName })
    const writable = await handle.createWritable()
    return {
      write: (chunk) => writable.write(chunk as Uint8Array<ArrayBuffer>),
      close: () => writable.close(),
      abort: () => writable.abort?.().catch(() => {}),
    }
  } catch (error) {
    if (isDownloadCancelled(error)) throw error
  }

  if (totalBytes > MAX_BUFFERED_BYTES) {
    throw new Error('This browser cannot stream files over 512 MB without an active service worker.')
  }

  const chunks: ArrayBuffer[] = []
  let buffered = 0
  return {
    write: async (chunk) => {
      buffered += chunk.byteLength
      if (buffered > MAX_BUFFERED_BYTES) {
        throw new Error('This browser cannot stream files over 512 MB without an active service worker.')
      }
      const copy = new Uint8Array(chunk.byteLength)
      copy.set(chunk)
      chunks.push(copy.buffer)
    },
    close: async () => {
      // Always mint as application/octet-stream so downloaded files never execute or sniff as documents.
      triggerAnchorDownload(new Blob(chunks, { type: 'application/octet-stream' }), suggestedName)
    },
    abort: async () => {
      chunks.length = 0
    },
  }
}

export const streamReadableToSink = async (
  stream: ReadableStream<Uint8Array>,
  sink: Sink,
  onProgress?: (loaded: number) => void,
): Promise<void> => {
  const reader = stream.getReader()
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        const bytes = value.byteLength
        await sink.write(value)
        loaded += bytes
        onProgress?.(loaded)
      }
    }
    await sink.close()
  } catch (error) {
    await sink.abort().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

const streamOpenedDownload = async (
  name: string,
  expectedSize: number | undefined,
  open: () => Promise<StoredReadable>,
  onProgress?: (loaded: number, total: number) => void,
): Promise<void> => {
  // Open sink synchronously inside click activation before awaiting storage read.
  const sinkPromise = openDownloadSink(name, {
    contentLength: expectedSize ?? 0,
    totalBytes: expectedSize ?? 0,
  })
  let stored: StoredReadable
  try {
    stored = await open()
  } catch (error) {
    const sink = await sinkPromise.catch(() => null)
    await sink?.abort().catch(() => {})
    throw error
  }
  const sink = await sinkPromise
  const total = expectedSize ?? stored.size
  await streamReadableToSink(stored.stream(), sink, (loaded) => {
    onProgress?.(loaded, total)
  })
}

export const downloadDriveFile = (
  openFile: (file: DriveFileEntry, options?: { signal?: AbortSignal }) => Promise<StoredReadable>,
  file: DriveFileEntry,
  options: { signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void } = {},
): Promise<void> =>
  streamOpenedDownload(
    file.name,
    file.size,
    () => openFile(file, { signal: options.signal }),
    options.onProgress,
  )

const buildRelativePath = (
  entries: Record<string, DriveEntry>,
  entry: DriveEntry,
  stopAtParentId: string | null,
): string => {
  const parts: string[] = [entry.name]
  const seen = new Set<string>([entry.id])
  let cursor = entry.parentId
  while (cursor !== null && cursor !== stopAtParentId && !seen.has(cursor)) {
    seen.add(cursor)
    const node = entries[cursor]
    if (!node) break
    parts.push(node.name)
    cursor = node.parentId
  }
  parts.reverse()
  return parts.join('/')
}

export const collectFilesForZip = (
  entries: Record<string, DriveEntry>,
  selectedIds: readonly string[],
): Array<{ file: DriveFileEntry, archivePath: string }> => {
  const rawItems: Array<{ file: DriveFileEntry, path: string }> = []
  const seenFiles = new Set<string>()

  for (const rootId of selectedIds) {
    const root = entries[rootId]
    if (!root) continue
    if (root.kind === 'file') {
      if (!seenFiles.has(root.id)) {
        seenFiles.add(root.id)
        rawItems.push({ file: root, path: root.name })
      }
      continue
    }
    const subtree = collectSubtree(entries, [root.id])
    for (const node of subtree) {
      if (node.kind !== 'file' || isEffectivelyTrashed(entries, node) || seenFiles.has(node.id)) continue
      seenFiles.add(node.id)
      rawItems.push({
        file: node,
        path: buildRelativePath(entries, node, root.parentId),
      })
    }
  }

  return deduplicateZipPaths(rawItems).map(({ file, archivePath }) => ({ file, archivePath }))
}

export const downloadStoredObject = (
  backend: Pick<DriveBackend, 'getObject'>,
  target: { url: string, key: string, name: string, size?: number },
  options: { signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void } = {},
): Promise<void> =>
  streamOpenedDownload(
    target.name,
    target.size,
    () => backend.getObject(target.url, target.key, { signal: options.signal }),
    options.onProgress,
  )

export const downloadSelectionAsZip = async (
  openFile: (file: DriveFileEntry, options?: { signal?: AbortSignal }) => Promise<StoredReadable>,
  entries: Record<string, DriveEntry>,
  selectedIds: readonly string[],
  archiveName: string,
  options: { signal?: AbortSignal, onProgress?: (fraction: number) => void } = {},
): Promise<void> => {
  const files = collectFilesForZip(entries, selectedIds)
  if (files.length === 0) throw new Error('No files selected to download')

  const totalBytes = files.reduce((sum, item) => sum + item.file.size, 0)
  const sink = await openDownloadSink(archiveName, { contentLength: 0, totalBytes })

  const zipEntries: ZipEntry[] = files.map(({ file, archivePath }) => {
    let opened: Promise<StoredReadable> | null = null
    return {
      path: archivePath,
      size: file.size,
      read: async (offset, len) => {
        opened ??= openFile(file, { signal: options.signal })
        const stored = await opened
        const buf = await stored.slice(offset, offset + len).arrayBuffer()
        return new Uint8Array(buf)
      },
    }
  })

  try {
    await writeZip(zipEntries, sink.write, options.onProgress)
    await sink.close()
  } catch (error) {
    await sink.abort().catch(() => {})
    throw error
  }
}
