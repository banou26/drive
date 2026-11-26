export type Id = string

/** Hybrid logical clock value as a fixed-width string, so plain string comparison orders it. See `clock.ts`. */
export type Stamp = string

export const FKN_BACKEND = 'fkn'

type NodeBase = {
  id: Id
  /** `null` is the root. A parent that is missing, deleted or part of a cycle reads as the root. */
  parentId: Id | null
  name: string
  createdAt: number
  starred: boolean
  trashedAt: number | null
  /** Set while a share link exists for the file. */
  sharedAt: number | null
}

export type FolderNode = NodeBase

export type FileNode = NodeBase & {
  contentId: Id
  /** The file's own last-modified time, not the upload time. */
  modifiedAt: number
}

export type Node = FolderNode | FileNode

export const isFile = (node: Node): node is FileNode => 'contentId' in node

/**
 * One stored copy of a content's bytes. `range` addresses a slice of a shared pack object.
 * `key` is set when this copy is sealed under a key of its own (after a share link to it was ended) and then replaces
 * the content's key for this copy alone, so every other copy stays readable.
 */
export type Replica = {
  backendId: string
  locator: string
  encrypted: boolean
  storedSize: number
  range?: [offset: number, length: number]
  key?: string
}

/** The bytes behind one or more file nodes. `key` opens every encrypted replica that carries none of its own. */
export type Content = {
  id: Id
  size: number
  /** As declared at upload. Never trusted for rendering, see `sniff.ts`. */
  mime: string
  key: string
  sha256?: string
  replicas: Replica[]
}

export type S3Config = {
  kind: 's3'
  name: string
  /** `https://host[:port]`, no path. */
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /** Folder inside the bucket, without leading or trailing `/`. Empty for the bucket's root. */
  prefix: string
  pathStyle: boolean
}

export type WebDavAuth = { username: string, password: string } | { token: string } | null

export type WebDavConfig = {
  kind: 'webdav'
  name: string
  /** The collection files go under, ending in `/`. */
  url: string
  auth: WebDavAuth
}

/** A folder on one device. The folder itself is a handle kept in that browser; other devices have to choose their own. */
export type LocalConfig = { kind: 'local', name: string }

/**
 * Storage the person added. `encrypted: false` stores readable bytes under readable folder and file names.
 * `mirror` asks for a copy of every file here even when it is not the default storage.
 */
export type BackendConfig = (S3Config | WebDavConfig | LocalConfig) & { encrypted: boolean, mirror: boolean }

export type BackendEntry = BackendConfig & { id: Id }

/** `primary` is where uploads go first, `FKN_BACKEND` or a backend id. `fknMirror` keeps a copy on FKN storage when it is not the primary. */
export type StorageSettings = { primary: string, fknMirror: boolean }

export const DEFAULT_STORAGE: StorageSettings = { primary: FKN_BACKEND, fknMirror: false }

/** What the UI reads. A new object per change; the maps inside are never mutated after it is published. */
export type LibraryView = {
  rev: number
  nodes: ReadonlyMap<Id, Node>
  contents: ReadonlyMap<Id, Content>
  backends: ReadonlyMap<Id, BackendEntry>
  /** A `primary` that names no existing backend reads as `FKN_BACKEND`. */
  storage: StorageSettings
}

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
