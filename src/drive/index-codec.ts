import {
  FKN_BACKEND_ID,
  type DriveEntry,
  type DriveFileEntry,
  type DriveFolderEntry,
  type DriveIndex,
  type DriveThumb,
  type StorageReplica,
} from './types'

/** Extensionless cloud.fs path so server metadata reveals neither names nor file types. */
export const INDEX_PATH = 'index'

export const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

export type IndexCodecErrorCode = 'corrupt' | 'unsupported-version'

export type IndexCodecError = Error & { code: IndexCodecErrorCode }

const codecError = (code: IndexCodecErrorCode, message: string): IndexCodecError =>
  Object.assign(new Error(message), { code })

export const isIndexCodecError = (error: unknown): error is IndexCodecError =>
  error instanceof Error && 'code' in error
  && ((error as { code: unknown }).code === 'corrupt' || (error as { code: unknown }).code === 'unsupported-version')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isThumb = (value: unknown): value is DriveThumb =>
  isRecord(value)
  && typeof value.url === 'string'
  && typeof value.key === 'string'
  && isFiniteNumber(value.offset)
  && isFiniteNumber(value.length)
  && isFiniteNumber(value.w)
  && isFiniteNumber(value.h)

const parseFolder = (id: string, raw: Record<string, unknown>): DriveFolderEntry | null => {
  if (
    typeof raw.name !== 'string'
    || (raw.parentId !== null && typeof raw.parentId !== 'string')
    || !isFiniteNumber(raw.createdAt)
    || !isFiniteNumber(raw.updatedAt)
  ) return null
  const entry: DriveFolderEntry = {
    id,
    kind: 'folder',
    parentId: raw.parentId,
    name: raw.name,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (raw.starred === true) entry.starred = true
  if (isFiniteNumber(raw.trashedAt)) entry.trashedAt = raw.trashedAt
  return entry
}

const parseReplica = (value: unknown): StorageReplica | null => {
  if (!isRecord(value)) return null
  if (
    typeof value.backendId !== 'string'
    || value.backendId.length === 0
    || typeof value.locator !== 'string'
    || (value.status === 'ready' && value.locator.length === 0)
    || typeof value.encrypted !== 'boolean'
    || (value.status !== 'ready' && value.status !== 'error')
    || !isFiniteNumber(value.updatedAt)
  ) return null
  if (value.key !== undefined && typeof value.key !== 'string') return null
  if (value.storedSize !== undefined && !isFiniteNumber(value.storedSize)) return null
  if (value.error !== undefined && typeof value.error !== 'string') return null

  const replica: StorageReplica = {
    backendId: value.backendId,
    locator: value.locator,
    encrypted: value.encrypted,
    status: value.status,
    updatedAt: value.updatedAt,
  }
  if (value.key !== undefined) replica.key = value.key
  if (value.storedSize !== undefined) replica.storedSize = value.storedSize
  if (value.error !== undefined) replica.error = value.error
  return replica
}

const parseFile = (id: string, raw: Record<string, unknown>): DriveFileEntry | null => {
  if (
    typeof raw.name !== 'string'
    || (raw.parentId !== null && typeof raw.parentId !== 'string')
    || typeof raw.mime !== 'string'
    || !isFiniteNumber(raw.size)
    || typeof raw.url !== 'string'
    || typeof raw.key !== 'string'
    || !isFiniteNumber(raw.createdAt)
    || !isFiniteNumber(raw.updatedAt)
  ) return null
  if (raw.thumb !== undefined && !isThumb(raw.thumb)) return null
  if (raw.backendId !== undefined && typeof raw.backendId !== 'string') return null
  if (raw.encrypted !== undefined && typeof raw.encrypted !== 'boolean') return null

  let replicas: StorageReplica[] | undefined
  if (raw.replicas !== undefined) {
    if (!Array.isArray(raw.replicas)) return null
    replicas = []
    for (const item of raw.replicas) {
      const parsed = parseReplica(item)
      if (!parsed) return null
      replicas.push(parsed)
    }
  }

  const entry: DriveFileEntry = {
    id,
    kind: 'file',
    parentId: raw.parentId,
    name: raw.name,
    mime: raw.mime,
    size: raw.size,
    url: raw.url,
    key: raw.key,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (raw.backendId !== undefined) entry.backendId = raw.backendId
  if (raw.encrypted !== undefined) entry.encrypted = raw.encrypted
  if (replicas !== undefined) entry.replicas = replicas
  if (raw.thumb) entry.thumb = raw.thumb
  if (raw.shared === true) entry.shared = true
  if (raw.starred === true) entry.starred = true
  if (isFiniteNumber(raw.trashedAt)) entry.trashedAt = raw.trashedAt
  return entry
}

/** Normalize a file entry's replicas, synthesizing a single primary replica for legacy v1 entries. */
export const getFileReplicas = (entry: DriveFileEntry): StorageReplica[] => {
  if (entry.replicas && entry.replicas.length > 0) return entry.replicas
  return [
    {
      backendId: entry.backendId ?? FKN_BACKEND_ID,
      locator: entry.url,
      ...(entry.key ? { key: entry.key } : {}),
      encrypted: entry.encrypted ?? true,
      storedSize: entry.size,
      status: 'ready',
      updatedAt: entry.updatedAt,
    },
  ]
}

/** Return the ready FKN Storage replica for an entry, or null if stored only on external backends. */
export const getFknReplica = (entry: DriveFileEntry): StorageReplica | null =>
  getFileReplicas(entry).find((r) => r.backendId === FKN_BACKEND_ID && r.status === 'ready') ?? null

export const isFilePrimaryEncrypted = (entry: DriveFileEntry): boolean =>
  getFileReplicas(entry)[0]?.encrypted ?? entry.encrypted ?? true

export const makeExternalEntryUrl = (backendId: string, locator: string): string =>
  `backend://${backendId}/${locator}`

export const replicaRefKey = (backendId: string, locator: string): string =>
  `${backendId}\0${locator}`

const parseEntry = (key: string, raw: unknown): DriveEntry | null => {
  if (!isRecord(raw) || raw.id !== key) return null
  if (raw.kind === 'folder') return parseFolder(key, raw)
  if (raw.kind === 'file') return parseFile(key, raw)
  return null
}

export const hasMultiBackendMetadata = (entries: Record<string, DriveEntry>): boolean =>
  Object.values(entries).some(
    (entry) =>
      entry.kind === 'file'
      && (entry.backendId !== undefined || entry.encrypted !== undefined || (entry.replicas !== undefined && entry.replicas.length > 0)),
  )

export const createEmptyIndex = (): DriveIndex => ({
  v: 1,
  entries: {},
  tombstones: {},
})

export const encodeIndex = (index: DriveIndex): Uint8Array => {
  const v: 1 | 2 = hasMultiBackendMetadata(index.entries) ? 2 : 1
  return new TextEncoder().encode(JSON.stringify({ ...index, v }))
}

export const decodeIndex = (bytes: Uint8Array): DriveIndex => {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw codecError('corrupt', 'Drive index is not valid UTF-8 JSON')
  }
  if (!isRecord(parsed)) throw codecError('corrupt', 'Drive index is not an object')
  if (parsed.v !== 1 && parsed.v !== 2) {
    if (typeof parsed.v === 'number' && parsed.v > 2) {
      throw codecError('unsupported-version', `Drive index format v${parsed.v} requires a newer version of Drive`)
    }
    throw codecError('corrupt', 'Drive index version is invalid')
  }
  if (!isRecord(parsed.entries)) throw codecError('corrupt', 'Drive index entries map is missing')

  const entries: Record<string, DriveEntry> = {}
  for (const [id, raw] of Object.entries(parsed.entries)) {
    const entry = parseEntry(id, raw)
    if (!entry) throw codecError('corrupt', `Drive index entry "${id}" is invalid`)
    entries[id] = entry
  }

  const tombstones: Record<string, number> = {}
  if (parsed.tombstones !== undefined) {
    if (!isRecord(parsed.tombstones)) throw codecError('corrupt', 'Drive index tombstones map is invalid')
    for (const [id, at] of Object.entries(parsed.tombstones)) {
      if (!isFiniteNumber(at)) throw codecError('corrupt', `Drive index tombstone "${id}" is invalid`)
      tombstones[id] = at
    }
  }

  return { v: parsed.v, entries, tombstones }
}

/** Merge two decoded indices by per-entry `updatedAt` and `tombstones`, keeping newer mutations from both sides. */
export const mergeIndices = (remote: DriveIndex, local: DriveIndex, now = Date.now()): DriveIndex => {
  const mergedTombstones: Record<string, number> = {}
  const minKeep = now - TOMBSTONE_MAX_AGE_MS

  for (const source of [remote.tombstones ?? {}, local.tombstones ?? {}]) {
    for (const [id, at] of Object.entries(source)) {
      if (at < minKeep) continue
      const prev = mergedTombstones[id]
      if (prev === undefined || at > prev) mergedTombstones[id] = at
    }
  }

  const entries: Record<string, DriveEntry> = {}
  const allIds = new Set([...Object.keys(remote.entries), ...Object.keys(local.entries)])
  for (const id of allIds) {
    const r = remote.entries[id]
    const l = local.entries[id]
    const winner = r && l ? (l.updatedAt > r.updatedAt ? l : r) : (r ?? l)
    if (!winner) continue
    const deadAt = mergedTombstones[id]
    if (deadAt !== undefined && deadAt >= winner.updatedAt) continue
    if (deadAt !== undefined && winner.updatedAt > deadAt) delete mergedTombstones[id]
    entries[id] = winner
  }

  const v: 1 | 2 = hasMultiBackendMetadata(entries) ? 2 : 1
  return { v, entries, tombstones: mergedTombstones }
}

export const isRetiredKeyError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  return error.message.includes('fkn:e2e-retired-format') || error.message.includes('fkn:e2e-stale-epoch')
}
