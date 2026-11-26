import type { LocalFolderBackendConfig, PutObjectInput, StoredReadable } from '../types'
import type { LocalDirectoryHandle, LocalHandleStore } from './local-handles'
import { createObjectExistsError, type RawStorageAdapter } from './types'

const localError = (code: 'local-disconnected' | 'local-permission-denied' | 'not-found', message: string): Error =>
  Object.assign(new Error(message), { code })

const isDomNotFound = (error: unknown): boolean =>
  (error as { name?: string } | null)?.name === 'NotFoundError'

const splitLocator = (locator: string): { dirs: string[], fileName: string } => {
  const parts = locator.split('/').filter(Boolean)
  const fileName = parts[parts.length - 1]
  if (!fileName) throw new Error('Invalid local locator')
  return { dirs: parts.slice(0, -1), fileName }
}

const makeFileReadable = (file: File, signal?: AbortSignal): StoredReadable => {
  const wrapBlob = (blob: Blob): StoredReadable => ({
    size: blob.size,
    stream: () => blob.stream(),
    arrayBuffer: async () => {
      if (signal?.aborted) throw signal.reason
      return blob.arrayBuffer()
    },
    slice: (start, end) => wrapBlob(blob.slice(start, end)),
  })
  return wrapBlob(file)
}

const requirePermission = async (handle: LocalDirectoryHandle, mode: 'read' | 'readwrite'): Promise<void> => {
  if (!handle.queryPermission || !handle.requestPermission) return
  const current = await handle.queryPermission({ mode })
  if (current === 'granted') return
  const asked = await handle.requestPermission({ mode }).catch(() => 'denied' as PermissionState)
  if (asked !== 'granted') {
    throw localError('local-permission-denied', 'Permission to access the selected local folder was denied')
  }
}

const resolveDir = async (
  root: LocalDirectoryHandle,
  dirs: readonly string[],
  create: boolean,
): Promise<LocalDirectoryHandle> => {
  let cursor = root
  for (const dir of dirs) {
    cursor = await cursor.getDirectoryHandle(dir, { create })
  }
  return cursor
}

export const createLocalFolderAdapter = (
  config: LocalFolderBackendConfig,
  handleStore: LocalHandleStore,
  options: { handleKey?: string, overrideHandle?: LocalDirectoryHandle | null } = {},
): RawStorageAdapter => {
  const handleKey = options.handleKey ?? config.id

  const getRootHandle = async (mode: 'read' | 'readwrite'): Promise<LocalDirectoryHandle> => {
    const handle = options.overrideHandle ?? (await handleStore.get(handleKey))
    if (!handle) {
      throw localError(
        'local-disconnected',
        `Local folder "${config.name}" is not connected on this device or browser`,
      )
    }
    await requirePermission(handle, mode)
    return handle
  }

  const checkFileExists = async (dir: LocalDirectoryHandle, fileName: string): Promise<boolean> => {
    try {
      await dir.getFileHandle(fileName, { create: false })
      return true
    } catch (error) {
      if (isDomNotFound(error)) return false
      throw error
    }
  }

  return {
    kind: 'local',

    putRaw: async (locator, data: PutObjectInput, opts) => {
      const root = await getRootHandle('readwrite')
      const { dirs, fileName } = splitLocator(locator)
      const dir = await resolveDir(root, dirs, true)
      const existedBefore = await checkFileExists(dir, fileName)
      if (opts?.createOnly && existedBefore) {
        throw createObjectExistsError(locator)
      }
      const fileHandle = await dir.getFileHandle(fileName, { create: true })
      const writable = await fileHandle.createWritable()
      const total = data instanceof Blob ? data.size : data.size

      try {
        if (data instanceof Blob) {
          await writable.write(data)
          if (opts?.signal?.aborted) throw opts.signal.reason
          opts?.onProgress?.({ loaded: data.size, total: data.size })
          await writable.close()
          return { size: data.size }
        }

        const reader = data.stream.getReader()
        let loaded = 0
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (opts?.signal?.aborted) throw opts.signal.reason
            if (done) break
            if (value && value.byteLength > 0) {
              const copy = new Uint8Array(new ArrayBuffer(value.byteLength))
              copy.set(value)
              await writable.write(copy)
              loaded += value.byteLength
              opts?.onProgress?.({ loaded, total })
            }
          }
        } catch (err) {
          await reader.cancel(err).catch(() => {})
          throw err
        }
        await writable.close()
        return { size: loaded }
      } catch (error) {
        await writable.abort?.().catch(() => {})
        if (!existedBefore) {
          await dir.removeEntry(fileName).catch(() => {})
        }
        throw error
      }
    },

    getRaw: async (locator, opts) => {
      const root = await getRootHandle('read')
      const { dirs, fileName } = splitLocator(locator)
      try {
        const dir = await resolveDir(root, dirs, false)
        const fh = await dir.getFileHandle(fileName, { create: false })
        const file = await fh.getFile()
        return makeFileReadable(file, opts?.signal)
      } catch (error) {
        if (isDomNotFound(error)) {
          throw localError('not-found', `File "${locator}" no longer exists in local folder "${config.name}"`)
        }
        throw error
      }
    },

    deleteRaw: async (locator) => {
      const root = await getRootHandle('readwrite')
      const { dirs, fileName } = splitLocator(locator)
      try {
        const dir = await resolveDir(root, dirs, false)
        await dir.removeEntry(fileName)
      } catch (error) {
        if (!isDomNotFound(error)) throw error
      }
    },

    exists: async (locator) => {
      const root = await getRootHandle('read')
      const { dirs, fileName } = splitLocator(locator)
      try {
        const dir = await resolveDir(root, dirs, false)
        await dir.getFileHandle(fileName, { create: false })
        return true
      } catch (error) {
        if (isDomNotFound(error)) return false
        throw error
      }
    },

    copyRaw: async (fromLocator, toLocator, opts) => {
      if (fromLocator === toLocator) {
        if (opts?.createOnly) throw createObjectExistsError(toLocator)
        return
      }
      const root = await getRootHandle('readwrite')
      const src = splitLocator(fromLocator)
      const dst = splitLocator(toLocator)
      const srcDir = await resolveDir(root, src.dirs, false)
      const srcHandle = await srcDir.getFileHandle(src.fileName, { create: false })
      const file = await srcHandle.getFile()

      const dstDir = await resolveDir(root, dst.dirs, true)
      const existedBefore = await checkFileExists(dstDir, dst.fileName)
      if (opts?.createOnly && existedBefore) {
        throw createObjectExistsError(toLocator)
      }
      const dstHandle = await dstDir.getFileHandle(dst.fileName, { create: true })
      const writable = await dstHandle.createWritable()
      try {
        await writable.write(file)
        await writable.close()
      } catch (error) {
        await writable.abort?.().catch(() => {})
        if (!existedBefore) {
          await dstDir.removeEntry(dst.fileName).catch(() => {})
        }
        throw error
      }
    },

    testConnection: async () => {
      try {
        const root = await getRootHandle('readwrite')
        const dir = await resolveDir(root, ['.fkn-drive'], true)
        const probeName = `.probe-${crypto.randomUUID()}`
        const fh = await dir.getFileHandle(probeName, { create: true })
        const writable = await fh.createWritable()
        await writable.write(new Uint8Array(new ArrayBuffer(1)))
        await writable.close()
        await dir.removeEntry(probeName).catch(() => {})
        return {
          ok: true,
          canWrite: true,
          via: 'local',
          message: `Connected to folder "${root.name}"`,
        }
      } catch (error) {
        return {
          ok: false,
          canWrite: false,
          via: 'local',
          message: error instanceof Error ? error.message : 'Unable to access local folder',
        }
      }
    },
  }
}
