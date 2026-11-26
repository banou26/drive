export const FKN_BACKEND_ID = 'fkn'

export type StorageBackendKind = 'fkn' | 's3' | 'webdav' | 'local'

export type ExternalBackendKind = Exclude<StorageBackendKind, 'fkn'>

export type S3BackendConfig = {
  id: string
  kind: 's3'
  name: string
  endpoint: string
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  prefix?: string
  forcePathStyle?: boolean
  encrypted: boolean
  mirror: boolean
  createdAt: number
  updatedAt: number
}

export type WebDavBackendConfig = {
  id: string
  kind: 'webdav'
  name: string
  baseUrl: string
  authType: 'none' | 'basic' | 'bearer'
  username?: string
  password?: string
  token?: string
  prefix?: string
  encrypted: boolean
  mirror: boolean
  createdAt: number
  updatedAt: number
}

export type LocalFolderBackendConfig = {
  id: string
  kind: 'local'
  name: string
  folderName?: string
  encrypted: boolean
  mirror: boolean
  createdAt: number
  updatedAt: number
}

export type ExternalBackendConfig = S3BackendConfig | WebDavBackendConfig | LocalFolderBackendConfig

export type BackendsConfig = {
  v: 1
  defaultBackendId: string
  fknMirror: boolean
  backends: ExternalBackendConfig[]
  updatedAt: number
}

export type BackendsReadResult =
  | { status: 'ok', config: BackendsConfig }
  | { status: 'missing' }
  | { status: 'locked' }
  | { status: 'retired', message: string }
  | { status: 'corrupt', message: string }
  | { status: 'unreachable', message: string }

/** Location and encryption state of a single stored copy of a file on one backend. */
export type StorageReplica = {
  backendId: string
  locator: string
  key?: string
  encrypted: boolean
  storedSize?: number
  status: 'ready' | 'error'
  error?: string
  updatedAt: number
}

export type DriveThumb = {
  url: string
  key: string
  offset: number
  length: number
  w: number
  h: number
}

export type DriveFolderEntry = {
  id: string
  kind: 'folder'
  parentId: string | null
  name: string
  starred?: true
  trashedAt?: number
  createdAt: number
  updatedAt: number
}

export type DriveFileEntry = {
  id: string
  kind: 'file'
  parentId: string | null
  name: string
  mime: string
  size: number
  url: string
  key: string
  backendId?: string
  encrypted?: boolean
  replicas?: StorageReplica[]
  thumb?: DriveThumb
  shared?: true
  starred?: true
  trashedAt?: number
  createdAt: number
  updatedAt: number
}

export type DriveEntry = DriveFolderEntry | DriveFileEntry

export type DriveIndex = {
  v: 1 | 2
  entries: Record<string, DriveEntry>
  tombstones?: Record<string, number>
}

export type DriveView = 'my-drive' | 'recent' | 'starred' | 'trash' | 'storage'

export type SortKey = 'name' | 'modified' | 'size'

export type SortDir = 'asc' | 'desc'

export type LayoutMode = 'list' | 'grid'

export type AccountProfile = {
  name: string
  image: string | null
  premium: boolean
  premiumUntil: number | null
}

export type QuotaInfo = {
  usedBytes: number
  limitBytes: number
  remaining: number
  objects: number
  maxObjects: number
}

export type StoredObjectInfo = {
  url: string
  size: number
  status: 'uploading' | 'ready'
  created: number
}

export type StoredReadable = {
  size: number
  stream: () => ReadableStream<Uint8Array>
  arrayBuffer: () => Promise<ArrayBuffer>
  slice: (start?: number, end?: number) => StoredReadable
}

export type IndexReadResult =
  | { status: 'ok', index: DriveIndex, updatedAt: string | null }
  | { status: 'missing' }
  | { status: 'locked' }
  | { status: 'retired', message: string }
  | { status: 'corrupt', message: string }
  | { status: 'unreachable', message: string }

export type PutObjectInput = Blob | { stream: ReadableStream<Uint8Array>, size: number }

export type DriveBackend = {
  accountInfo: () => Promise<AccountProfile | null>
  login: () => Promise<boolean>
  logout: () => Promise<void>
  onAccountChange: (callback: (switched: boolean) => void) => Promise<() => void>
  readIndex: () => Promise<IndexReadResult>
  writeIndex: (bytes: Uint8Array, ifUpdatedAt?: string | null) => Promise<{ updatedAt: string | null }>
  removeIndex?: () => Promise<void>
  readBackendsConfig: () => Promise<BackendsReadResult>
  writeBackendsConfig: (bytes: Uint8Array) => Promise<void>
  removeBackendsConfig?: () => Promise<void>
  relayFetch?: (input: string, init?: RequestInit) => Promise<Response>
  quota: () => Promise<QuotaInfo | null>
  putObject: (
    data: PutObjectInput,
    options?: {
      key?: string
      signal?: AbortSignal
      onProgress?: (progress: { loaded: number, total: number }) => void
    },
  ) => Promise<StoredObjectInfo & { key: string }>
  getObject: (
    url: string,
    key: string,
    options?: { signal?: AbortSignal },
  ) => Promise<StoredReadable>
  listObjects: () => Promise<StoredObjectInfo[]>
  deleteObject: (url: string) => Promise<void>
  storageAvailable: () => Promise<boolean>
}
