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
  thumb?: DriveThumb
  shared?: true
  starred?: true
  trashedAt?: number
  createdAt: number
  updatedAt: number
}

export type DriveEntry = DriveFolderEntry | DriveFileEntry

export type DriveIndex = {
  v: 1
  entries: Record<string, DriveEntry>
  tombstones?: Record<string, number>
}

export type DriveView = 'my-drive' | 'recent' | 'starred' | 'trash'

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
