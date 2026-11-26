import {
  createExternalAdapter,
  createLocalHandleStore,
  isObjectExistsError,
  makeLocalHandleKey,
  type AdapterTestResult,
  type LocalDirectoryHandle,
  type LocalHandleStore,
  type RawStorageAdapter,
} from './adapters'
import { createDefaultBackendsConfig } from './backends-codec'
import { createDecryptedReadable, encryptBlobOrStream, generateEncryptionKey } from './crypto-stream'
import { createHttpTransport } from './http-transport'
import { getFileReplicas, makeExternalEntryUrl } from './index-codec'
import { getBreadcrumbs, sanitizeSegment } from './tree'
import {
  FKN_BACKEND_ID,
  type BackendsConfig,
  type DriveBackend,
  type DriveEntry,
  type DriveFileEntry,
  type DriveIndex,
  type ExternalBackendConfig,
  type PutObjectInput,
  type StorageReplica,
  type StoredReadable,
} from './types'

export type UploadedReplicaResult = {
  replica: StorageReplica
  url: string
  key: string
  size: number
}

export type PreparedPlaintextMove = {
  nextReplica: StorageReplica
  commitCleanup: () => Promise<void>
  rollback: () => Promise<void>
}

const BLOB_DIR = '.fkn-drive/blobs'
const MAX_COLLISION_RETRIES = 50

const splitExt = (fileName: string): [string, string] => {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0 || dot === fileName.length - 1) return [fileName, '']
  return [fileName.slice(0, dot), fileName.slice(dot)]
}

/** Build a non-trashed relative path (`Folder/Sub/file.ext`) from root for an entry. */
export const buildEntryRelativePath = (
  entries: Record<string, DriveEntry>,
  parentId: string | null,
  name: string,
): string => {
  const crumbs = getBreadcrumbs(entries, parentId)
  const parts = [...crumbs.map((c) => c.name), name]
  return parts.join('/')
}

/** Collect normalized lowercase locators currently used by plaintext replicas on one backend. */
export const collectBackendPlaintextLocators = (
  index: DriveIndex,
  backendId: string,
  excludeEntryId?: string,
): Set<string> => {
  const used = new Set<string>()
  for (const entry of Object.values(index.entries)) {
    if (entry.kind !== 'file' || entry.id === excludeEntryId) continue
    for (const rep of getFileReplicas(entry)) {
      if (rep.backendId === backendId && !rep.encrypted) {
        used.add(rep.locator.toLowerCase())
      }
    }
  }
  return used
}

/** Sanitize and deduplicate a human-readable relative path for an unencrypted backend object. */
export const buildPlaintextLocator = (
  relativePath: string,
  existingLocators: ReadonlySet<string>,
): string => {
  const rawParts = relativePath.split(/[\\/]+/).filter(Boolean).map(sanitizeSegment)
  const parts = rawParts.length > 0 ? rawParts : ['unnamed']
  if (parts[0]?.toLowerCase() === '.fkn-drive') {
    parts[0] = '_fkn-drive'
  }
  const leaf = parts[parts.length - 1] ?? 'unnamed'
  const dir = parts.slice(0, -1).join('/')
  const [stem, ext] = splitExt(leaf)

  let candidate = dir ? `${dir}/${leaf}` : leaf
  let n = 1
  while (existingLocators.has(candidate.toLowerCase())) {
    const renamed = `${stem} (${n})${ext}`
    candidate = dir ? `${dir}/${renamed}` : renamed
    n++
  }
  return candidate
}

/** Route object reads, writes, moves, deletes, and failover across FKN and external backends. */
export const createStorageRouter = (
  fknBackend: DriveBackend,
  options: {
    handleStore?: LocalHandleStore
    getBackendsConfig?: () => BackendsConfig
  } = {},
) => {
  const handleStore = options.handleStore ?? createLocalHandleStore()
  const transport = createHttpTransport(fknBackend.relayFetch)
  const adapterCache = new Map<string, { signature: string, adapter: RawStorageAdapter }>()
  const reservedByBackend = new Map<string, Set<string>>()
  let accountScope: string | null = null
  let configProvider: () => BackendsConfig = options.getBackendsConfig ?? createDefaultBackendsConfig

  const configSignature = (cfg: ExternalBackendConfig): string => JSON.stringify(cfg)

  const resolveLocalKey = (backendId: string): string => makeLocalHandleKey(accountScope, backendId)

  const getConfig = (): BackendsConfig => configProvider()

  const findExternalConfig = (backendId: string): ExternalBackendConfig | null =>
    getConfig().backends.find((b) => b.id === backendId) ?? null

  const getReservedSet = (backendId: string): Set<string> => {
    let set = reservedByBackend.get(backendId)
    if (!set) {
      set = new Set()
      reservedByBackend.set(backendId, set)
    }
    return set
  }

  const reservePlaintextLocator = (
    backendId: string,
    relativePath: string,
    existingLocators: ReadonlySet<string>,
  ): { locator: string, release: () => void } => {
    const cfg = findExternalConfig(backendId)
    if (!cfg || cfg.encrypted) {
      return { locator: '', release: () => {} }
    }
    const reserved = getReservedSet(backendId)
    const combined = new Set(existingLocators)
    for (const r of reserved) combined.add(r)
    const locator = buildPlaintextLocator(relativePath, combined)
    const key = locator.toLowerCase()
    reserved.add(key)
    let released = false
    return {
      locator,
      release: () => {
        if (!released) {
          released = true
          reserved.delete(key)
        }
      },
    }
  }

  const getAdapterForConfig = (cfg: ExternalBackendConfig): RawStorageAdapter => {
    const sig = configSignature(cfg)
    const cached = adapterCache.get(cfg.id)
    if (cached && cached.signature === sig) return cached.adapter
    const adapter = createExternalAdapter(cfg, {
      transport,
      handleStore,
      localHandleKey: cfg.kind === 'local' ? resolveLocalKey(cfg.id) : undefined,
    })
    adapterCache.set(cfg.id, { signature: sig, adapter })
    return adapter
  }

  const getAdapter = (backendId: string): { config: ExternalBackendConfig, adapter: RawStorageAdapter } => {
    const cfg = findExternalConfig(backendId)
    if (!cfg) {
      throw Object.assign(new Error(`Storage backend "${backendId}" is not configured`), { code: 'backend-missing' })
    }
    return { config: cfg, adapter: getAdapterForConfig(cfg) }
  }

  const uploadToBackend = async (
    backendId: string,
    data: PutObjectInput,
    meta: {
      relativePath: string
      mime: string
      existingLocators?: ReadonlySet<string>
      reservedLocator?: string
    },
    opts?: {
      signal?: AbortSignal
      onProgress?: (progress: { loaded: number, total: number }) => void
    },
  ): Promise<UploadedReplicaResult> => {
    const plainSize = data instanceof Blob ? data.size : data.size

    if (backendId === FKN_BACKEND_ID) {
      const putRes = await fknBackend.putObject(data, {
        signal: opts?.signal,
        onProgress: opts?.onProgress,
      })
      const replica: StorageReplica = {
        backendId: FKN_BACKEND_ID,
        locator: putRes.url,
        key: putRes.key,
        encrypted: true,
        storedSize: putRes.size,
        status: 'ready',
        updatedAt: putRes.created,
      }
      return { replica, url: putRes.url, key: putRes.key, size: putRes.size }
    }

    const { config, adapter } = getAdapter(backendId)
    const now = Date.now()

    if (config.encrypted) {
      const key = generateEncryptionKey()
      const locator = `${BLOB_DIR}/${crypto.randomUUID()}.enc`
      const encrypted = encryptBlobOrStream(data, key, { signal: opts?.signal })
      const putRes = await adapter.putRaw(
        locator,
        { stream: encrypted.stream, size: encrypted.size },
        {
          contentType: 'application/octet-stream',
          signal: opts?.signal,
          onProgress: opts?.onProgress
            ? ({ loaded, total }) => {
                const ratio = total > 0 ? Math.min(1, loaded / total) : 1
                opts.onProgress?.({ loaded: Math.round(ratio * plainSize), total: plainSize })
              }
            : undefined,
        },
      )
      const replica: StorageReplica = {
        backendId: config.id,
        locator,
        key,
        encrypted: true,
        storedSize: putRes.size,
        status: 'ready',
        updatedAt: now,
      }
      return {
        replica,
        url: makeExternalEntryUrl(config.id, locator),
        key,
        size: plainSize,
      }
    }

    const reserved = getReservedSet(config.id)
    const avoid = new Set(meta.existingLocators ?? [])
    for (const r of reserved) avoid.add(r)

    // Non-replayable streams pre-check existence so they pick an unused destination before reading.
    let locator = meta.reservedLocator
      ? meta.reservedLocator
      : buildPlaintextLocator(meta.relativePath, avoid)

    if (!(data instanceof Blob)) {
      for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
        if (!(await adapter.exists(locator))) break
        avoid.add(locator.toLowerCase())
        locator = buildPlaintextLocator(meta.relativePath, avoid)
      }
    }

    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      const key = locator.toLowerCase()
      const ownReservation = !reserved.has(key)
      if (ownReservation) reserved.add(key)
      try {
        await adapter.putRaw(locator, data, {
          contentType: meta.mime || 'application/octet-stream',
          createOnly: true,
          signal: opts?.signal,
          onProgress: opts?.onProgress,
        })
        const replica: StorageReplica = {
          backendId: config.id,
          locator,
          encrypted: false,
          storedSize: plainSize,
          status: 'ready',
          updatedAt: now,
        }
        return {
          replica,
          url: makeExternalEntryUrl(config.id, locator),
          key: '',
          size: plainSize,
        }
      } catch (error) {
        if (ownReservation) reserved.delete(key)
        if (isObjectExistsError(error) && data instanceof Blob && attempt < MAX_COLLISION_RETRIES - 1) {
          avoid.add(key)
          locator = buildPlaintextLocator(meta.relativePath, avoid)
          continue
        }
        throw error
      } finally {
        if (ownReservation) {
          reserved.delete(key)
        }
      }
    }
    throw new Error(`Unable to allocate unique filename for "${meta.relativePath}"`)
  }

  const readReplica = async (
    replica: StorageReplica,
    opts?: { signal?: AbortSignal },
  ): Promise<StoredReadable> => {
    if (replica.backendId === FKN_BACKEND_ID) {
      if (!replica.key) throw new Error('Missing encryption key for FKN replica')
      return fknBackend.getObject(replica.locator, replica.key, opts)
    }

    const { adapter } = getAdapter(replica.backendId)
    if (replica.encrypted) {
      if (!replica.key) throw new Error('Missing encryption key for encrypted replica')
      const raw = await adapter.getRaw(replica.locator, {
        signal: opts?.signal,
        expectedSize: replica.storedSize,
      })
      return createDecryptedReadable(raw, replica.key, opts)
    }

    // Probe upstream without pre-filling size on plaintext HTTP objects so unreachable primaries fail over immediately.
    const expected = adapter.kind === 'local' ? replica.storedSize : undefined
    return adapter.getRaw(replica.locator, {
      signal: opts?.signal,
      expectedSize: expected,
    })
  }

  const readFile = async (
    entry: DriveFileEntry,
    opts?: { signal?: AbortSignal },
  ): Promise<{ readable: StoredReadable, replica: StorageReplica }> => {
    const candidates = getFileReplicas(entry).filter((r) => r.status === 'ready')
    if (candidates.length === 0) {
      throw new Error(`No readable storage replica exists for "${entry.name}"`)
    }
    let firstError: unknown = null
    for (const replica of candidates) {
      if (opts?.signal?.aborted) throw opts.signal.reason
      try {
        const readable = await readReplica(replica, opts)
        return { readable, replica }
      } catch (error) {
        if (opts?.signal?.aborted) throw error
        firstError ??= error
      }
    }
    throw firstError instanceof Error ? firstError : new Error(`Unable to read "${entry.name}"`)
  }

  const deleteReplica = async (replica: Pick<StorageReplica, 'backendId' | 'locator'>): Promise<void> => {
    if (replica.backendId === FKN_BACKEND_ID) {
      await fknBackend.deleteObject(replica.locator)
      return
    }
    const cfg = findExternalConfig(replica.backendId)
    if (!cfg) return
    await getAdapterForConfig(cfg).deleteRaw(replica.locator)
  }

  const existsReplica = async (replica: Pick<StorageReplica, 'backendId' | 'locator'>): Promise<boolean> => {
    if (replica.backendId === FKN_BACKEND_ID) {
      const listed = await fknBackend.listObjects()
      return listed.some((o) => o.status === 'ready' && o.url === replica.locator)
    }
    const cfg = findExternalConfig(replica.backendId)
    if (!cfg) return false
    return getAdapterForConfig(cfg).exists(replica.locator)
  }

  const preparePlaintextMove = async (
    replica: StorageReplica,
    nextRelativePath: string,
    existingLocators: ReadonlySet<string>,
  ): Promise<PreparedPlaintextMove | null> => {
    if (replica.backendId === FKN_BACKEND_ID || replica.encrypted || replica.status !== 'ready') return null
    const cfg = findExternalConfig(replica.backendId)
    if (!cfg) return null
    const adapter = getAdapterForConfig(cfg)
    if (!adapter.copyRaw) return null

    const cleanExisting = new Set(existingLocators)
    for (const r of getReservedSet(replica.backendId)) cleanExisting.add(r)
    cleanExisting.delete(replica.locator.toLowerCase())

    let nextLocator = buildPlaintextLocator(nextRelativePath, cleanExisting)
    if (nextLocator === replica.locator) return null

    if (nextLocator.toLowerCase() === replica.locator.toLowerCase()) {
      const tempLocator = `.fkn-drive/.rename-${crypto.randomUUID()}`
      await adapter.copyRaw(replica.locator, tempLocator, { createOnly: true })
      try {
        await adapter.deleteRaw(replica.locator)
        await adapter.copyRaw(tempLocator, nextLocator, { createOnly: true })
      } catch (err) {
        await adapter.copyRaw(tempLocator, replica.locator).catch(() => {})
        await adapter.deleteRaw(tempLocator).catch(() => {})
        throw err
      }
      return {
        nextReplica: {
          ...replica,
          locator: nextLocator,
          updatedAt: Date.now(),
        },
        commitCleanup: async () => {
          await adapter.deleteRaw(tempLocator).catch(() => {})
        },
        rollback: async () => {
          await adapter.deleteRaw(nextLocator).catch(() => {})
          await adapter.copyRaw?.(tempLocator, replica.locator).catch(() => {})
          await adapter.deleteRaw(tempLocator).catch(() => {})
        },
      }
    }

    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      try {
        await adapter.copyRaw(replica.locator, nextLocator, { createOnly: true })
        const chosen = nextLocator
        return {
          nextReplica: {
            ...replica,
            locator: chosen,
            updatedAt: Date.now(),
          },
          commitCleanup: async () => {
            await adapter.deleteRaw(replica.locator).catch(() => {})
          },
          rollback: async () => {
            await adapter.deleteRaw(chosen).catch(() => {})
          },
        }
      } catch (error) {
        if (isObjectExistsError(error) && attempt < MAX_COLLISION_RETRIES - 1) {
          cleanExisting.add(nextLocator.toLowerCase())
          nextLocator = buildPlaintextLocator(nextRelativePath, cleanExisting)
          continue
        }
        throw error
      }
    }
    throw new Error(`Unable to allocate destination path for "${nextRelativePath}"`)
  }

  const copyFileToBackend = async (
    entry: DriveFileEntry,
    targetBackendId: string,
    relativePath: string,
    existingLocators: ReadonlySet<string>,
    opts?: { signal?: AbortSignal },
  ): Promise<StorageReplica> => {
    const avoided = new Set(existingLocators)
    for (let attempt = 0; attempt < MAX_COLLISION_RETRIES; attempt++) {
      const { readable } = await readFile(entry, opts)
      try {
        const uploaded = await uploadToBackend(
          targetBackendId,
          { stream: readable.stream(), size: readable.size },
          { relativePath, mime: entry.mime, existingLocators: avoided },
          opts,
        )
        return uploaded.replica
      } catch (error) {
        if (isObjectExistsError(error) && attempt < MAX_COLLISION_RETRIES - 1) {
          const dup = buildPlaintextLocator(relativePath, avoided)
          avoided.add(dup.toLowerCase())
          continue
        }
        throw error
      }
    }
    throw new Error(`Unable to copy "${entry.name}" without destination collision`)
  }

  const testBackend = async (
    configOrId: ExternalBackendConfig | typeof FKN_BACKEND_ID,
    opts?: { localHandleOverride?: LocalDirectoryHandle | null },
  ): Promise<AdapterTestResult> => {
    if (configOrId === FKN_BACKEND_ID) {
      const ok = await fknBackend.storageAvailable().catch(() => false)
      return {
        ok,
        canWrite: ok,
        via: 'direct',
        message: ok ? 'Connected to FKN Storage' : 'FKN Storage unavailable',
      }
    }
    return createExternalAdapter(configOrId, {
      transport,
      handleStore,
      localHandleKey: configOrId.kind === 'local' ? resolveLocalKey(configOrId.id) : undefined,
      localHandleOverride: opts?.localHandleOverride,
    }).testConnection()
  }

  const getPrimaryBackendId = (): string => {
    const cfg = getConfig()
    if (cfg.defaultBackendId === FKN_BACKEND_ID) return FKN_BACKEND_ID
    return cfg.backends.some((b) => b.id === cfg.defaultBackendId) ? cfg.defaultBackendId : FKN_BACKEND_ID
  }

  const getMirrorTargets = (primaryBackendId: string): string[] => {
    const cfg = getConfig()
    const targets: string[] = []
    if (cfg.fknMirror && primaryBackendId !== FKN_BACKEND_ID) targets.push(FKN_BACKEND_ID)
    for (const backend of cfg.backends) {
      if (backend.mirror && backend.id !== primaryBackendId) targets.push(backend.id)
    }
    return targets
  }

  return {
    handleStore,
    getConfig,
    setConfigProvider: (provider: () => BackendsConfig) => {
      configProvider = provider
    },
    setAccountScope: (name: string | null) => {
      if (accountScope !== name) {
        accountScope = name
        adapterCache.clear()
      }
    },
    getLocalHandleKey: resolveLocalKey,
    clearCache: () => {
      adapterCache.clear()
      reservedByBackend.clear()
    },
    reservePlaintextLocator,
    getPrimaryBackendId,
    getMirrorTargets,
    uploadToBackend,
    readReplica,
    readFile,
    deleteReplica,
    existsReplica,
    preparePlaintextMove,
    copyFileToBackend,
    testBackend,
  }
}

export type StorageRouter = ReturnType<typeof createStorageRouter>
