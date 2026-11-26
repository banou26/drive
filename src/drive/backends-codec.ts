import {
  FKN_BACKEND_ID,
  type BackendsConfig,
  type ExternalBackendConfig,
  type LocalFolderBackendConfig,
  type S3BackendConfig,
  type WebDavBackendConfig,
} from './types'

/** Extensionless cloud.fs path so server metadata reveals no names or types. */
export const BACKENDS_PATH = 'backends'

export type BackendsCodecErrorCode = 'corrupt' | 'unsupported-version'

export type BackendsCodecError = Error & { code: BackendsCodecErrorCode }

const codecError = (code: BackendsCodecErrorCode, message: string): BackendsCodecError =>
  Object.assign(new Error(message), { code })

export const isBackendsCodecError = (error: unknown): error is BackendsCodecError =>
  error instanceof Error
  && 'code' in error
  && ((error as { code: unknown }).code === 'corrupt' || (error as { code: unknown }).code === 'unsupported-version')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

const normalizeHttpUrl = (raw: string): string => {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw codecError('corrupt', 'Backend URL is invalid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw codecError('corrupt', 'Backend URL must use http or https')
  }
  if (parsed.username || parsed.password) {
    throw codecError('corrupt', 'Backend URL must not embed credentials')
  }
  return parsed.href.replace(/\/+$/, '')
}

/** Normalize an optional object key / directory prefix and reject parent traversal segments. */
export const normalizePrefix = (raw?: string): string => {
  if (!raw) return ''
  const parts = raw
    .split(/[\\/]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw codecError('corrupt', 'Backend prefix cannot contain "." or ".."')
    }
  }
  return parts.join('/')
}

const parseS3Backend = (raw: Record<string, unknown>): S3BackendConfig | null => {
  if (
    !isNonEmptyString(raw.id)
    || !isNonEmptyString(raw.name)
    || !isNonEmptyString(raw.endpoint)
    || !isNonEmptyString(raw.bucket)
    || !isNonEmptyString(raw.region)
    || !isNonEmptyString(raw.accessKeyId)
    || typeof raw.secretAccessKey !== 'string'
    || raw.secretAccessKey.length === 0
    || typeof raw.encrypted !== 'boolean'
    || typeof raw.mirror !== 'boolean'
    || !isFiniteNumber(raw.createdAt)
    || !isFiniteNumber(raw.updatedAt)
  ) return null

  const endpoint = normalizeHttpUrl(raw.endpoint)
  const prefix = typeof raw.prefix === 'string' ? normalizePrefix(raw.prefix) : ''
  const config: S3BackendConfig = {
    id: raw.id.trim(),
    kind: 's3',
    name: raw.name.trim(),
    endpoint,
    bucket: raw.bucket.trim(),
    region: raw.region.trim(),
    accessKeyId: raw.accessKeyId.trim(),
    secretAccessKey: raw.secretAccessKey,
    encrypted: raw.encrypted,
    mirror: raw.mirror,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (prefix) config.prefix = prefix
  if (raw.forcePathStyle === true) config.forcePathStyle = true
  return config
}

const parseWebDavBackend = (raw: Record<string, unknown>): WebDavBackendConfig | null => {
  if (
    !isNonEmptyString(raw.id)
    || !isNonEmptyString(raw.name)
    || !isNonEmptyString(raw.baseUrl)
    || (raw.authType !== 'none' && raw.authType !== 'basic' && raw.authType !== 'bearer')
    || typeof raw.encrypted !== 'boolean'
    || typeof raw.mirror !== 'boolean'
    || !isFiniteNumber(raw.createdAt)
    || !isFiniteNumber(raw.updatedAt)
  ) return null

  const baseUrl = normalizeHttpUrl(raw.baseUrl)
  const prefix = typeof raw.prefix === 'string' ? normalizePrefix(raw.prefix) : ''
  const config: WebDavBackendConfig = {
    id: raw.id.trim(),
    kind: 'webdav',
    name: raw.name.trim(),
    baseUrl,
    authType: raw.authType,
    encrypted: raw.encrypted,
    mirror: raw.mirror,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (typeof raw.username === 'string' && raw.username.length > 0) config.username = raw.username
  if (typeof raw.password === 'string' && raw.password.length > 0) config.password = raw.password
  if (typeof raw.token === 'string' && raw.token.length > 0) config.token = raw.token
  if (prefix) config.prefix = prefix
  return config
}

const parseLocalBackend = (raw: Record<string, unknown>): LocalFolderBackendConfig | null => {
  if (
    !isNonEmptyString(raw.id)
    || !isNonEmptyString(raw.name)
    || typeof raw.encrypted !== 'boolean'
    || typeof raw.mirror !== 'boolean'
    || !isFiniteNumber(raw.createdAt)
    || !isFiniteNumber(raw.updatedAt)
  ) return null

  const config: LocalFolderBackendConfig = {
    id: raw.id.trim(),
    kind: 'local',
    name: raw.name.trim(),
    encrypted: raw.encrypted,
    mirror: raw.mirror,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }
  if (typeof raw.folderName === 'string' && raw.folderName.trim().length > 0) {
    config.folderName = raw.folderName.trim()
  }
  return config
}

const parseBackend = (raw: unknown): ExternalBackendConfig | null => {
  if (!isRecord(raw)) return null
  if (raw.id === FKN_BACKEND_ID) return null
  if (raw.kind === 's3') return parseS3Backend(raw)
  if (raw.kind === 'webdav') return parseWebDavBackend(raw)
  if (raw.kind === 'local') return parseLocalBackend(raw)
  return null
}

/** Return the default configuration with built-in FKN Storage as primary. */
export const createDefaultBackendsConfig = (): BackendsConfig => ({
  v: 1,
  defaultBackendId: FKN_BACKEND_ID,
  fknMirror: false,
  backends: [],
  updatedAt: 0,
})

export const encodeBackendsConfig = (config: BackendsConfig): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(config))

export const decodeBackendsConfig = (bytes: Uint8Array): BackendsConfig => {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw codecError('corrupt', 'Storage backends config is not valid UTF-8 JSON')
  }
  if (!isRecord(parsed)) throw codecError('corrupt', 'Storage backends config is not an object')
  if (parsed.v !== 1) {
    if (typeof parsed.v === 'number' && parsed.v > 1) {
      throw codecError('unsupported-version', `Backends config format v${parsed.v} requires a newer version of Drive`)
    }
    throw codecError('corrupt', 'Storage backends config version is invalid')
  }
  if (!isNonEmptyString(parsed.defaultBackendId) || typeof parsed.fknMirror !== 'boolean' || !Array.isArray(parsed.backends)) {
    throw codecError('corrupt', 'Storage backends config fields are invalid')
  }

  const backends: ExternalBackendConfig[] = []
  const seen = new Set<string>()
  for (const item of parsed.backends) {
    const backend = parseBackend(item)
    if (!backend) throw codecError('corrupt', 'Storage backend entry is invalid')
    if (seen.has(backend.id)) throw codecError('corrupt', `Duplicate backend id "${backend.id}"`)
    seen.add(backend.id)
    backends.push(backend)
  }

  const defaultBackendId = parsed.defaultBackendId === FKN_BACKEND_ID || seen.has(parsed.defaultBackendId)
    ? parsed.defaultBackendId
    : FKN_BACKEND_ID

  return {
    v: 1,
    defaultBackendId,
    fknMirror: parsed.fknMirror,
    backends,
    updatedAt: isFiniteNumber(parsed.updatedAt) ? parsed.updatedAt : 0,
  }
}
