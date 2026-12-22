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
  /** The content its link opens when that is a copy of its own, see `linkCopyId`. */
  linkCopy?: Id
  /** Set when the person chose to include places in its link. */
  sharedPlaces?: true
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

/** A run of bytes inside a pack: a content with no file of its own that holds many small images end to end. */
export type PackSlice = { pack: Id, offset: number, length: number }

/** The declared type of a pack content. */
export const PACK_MIME = 'application/x-drive-pack'

/** What a photo or video says about itself, read from the file when it is uploaded. */
export type Media = {
  kind: 'image' | 'video'
  /** When it was taken, in ms: from the file where it says, else the file's own modified time. */
  takenAt: number
  /** Minutes east of UTC where it was taken, when the file says. A day in the timeline is a day there. */
  zone?: number
  /** As displayed, after the file's own rotation. 0 when the file could not say. */
  width: number
  height: number
  durationMs?: number
  camera?: string
  place?: [latitude: number, longitude: number]
}

/**
 * Small pictures made from a photo or video, kept in packs. `grid` is the timeline tile, `tint` its average colour
 * as `#rrggbb` shown while it loads, and `seek` the frames a video's seek bar previews, one every `every` ms.
 */
export type Thumbs = { grid: PackSlice, tint: string, seek?: { every: number, frames: PackSlice[] } }

/** The bytes behind one or more file nodes. `key` opens every encrypted replica that carries none of its own. */
export type Content = {
  id: Id
  size: number
  /** As declared at upload. Never trusted for rendering, see `sniff.ts`. */
  mime: string
  key: string
  sha256?: string
  replicas: Replica[]
  /** Backends this content was explicitly removed from, so reconciliation does not copy it back there. */
  omitted?: readonly string[]
  media?: Media
  thumbs?: Thumbs
}

/**
 * A link to a folder or an album as it was when the link was made. The link opens a manifest: a sealed object on
 * FKN storage listing the files with the key of each one's FKN copy, or of the link's own (see `linkCopyId`). `exposed` records
 * which copies the manifest names, as `[content id, locator]`, because ending the link means storing each of them again
 * under a fresh key, or removing it when it is the link's own. `ending` is set once the manifest is deleted and stays until
 * every exposed copy is dealt with or is still named by another link.
 */
export type Share = {
  id: Id
  kind: 'folder' | 'album'
  /** The folder's or album's id. */
  target: Id
  name: string
  madeAt: number
  count: number
  manifest: { locator: string, key: string }
  /** The link's own pack of thumbnails, holding only the pictures of its files. */
  pack: { locator: string, key: string } | null
  exposed: readonly (readonly [content: Id, locator: string])[]
  /** Set when the person chose to include places. */
  places?: true
  ending: boolean
}

/**
 * What a folder or album link opens, as JSON in a sealed object. It names only files of that folder tree or album
 * that were not in the trash when the link was made, and nothing else of the library.
 */
export type ShareManifest = {
  v: 1
  kind: 'folder' | 'album'
  name: string
  madeAt: number
  /** A folder link's folders, the shared folder first. `parent` indexes this list and is -1 for the first. */
  folders: { name: string, parent: number }[]
  files: ShareFile[]
  pack: { locator: string, key: string } | null
  /** Set when the person chose to include places. A link from before that choice lists them without it: they are not shown. */
  places?: true
}

export type ShareFile = {
  name: string
  /** Index into `folders`; -1 in an album link. */
  folder: number
  size: number
  modifiedAt: number
  locator: string
  key: string
  media?: Media
  /** Where its picture sits in the link's pack. */
  thumb?: { offset: number, length: number, tint: string }
}

export const SHARE_MAX_FILES = 20_000

/** A named set of files. `items` maps a file's id to when it was added; a file that is gone or trashed is skipped on reading. */
export type Album = { id: Id, name: string, createdAt: number, cover: Id | null, items: ReadonlyMap<Id, number> }

/**
 * An FKN app the person lets add files. `id` is what follows `fkn:app:` in its app id, and `folder` the folder its files
 * go to, `null` until the first one.
 */
export type AllowedApp = { id: Id, allowedAt: number, folder: Id | null }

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
 * Storage inside another service's own web app, reached through a page of that service attached in a frame. No
 * credential is kept: the session lives in the frame's cookie jar on this device, so every device signs in itself.
 * `jar` is which session the frame runs on: `persistent` is FKN's own jar, `native` the person's own browser session
 * (it needs the FKN extension). `folder` is the folder inside the service that holds everything.
 */
export type SiteConfig = { kind: 'site', name: string, provider: string, jar: 'persistent' | 'native', folder: string }

/**
 * Storage the person added. `encrypted: false` stores readable bytes under readable folder and file names.
 * `mirror` asks for a copy of every file here even when it is not the default storage.
 */
export type BackendConfig = (S3Config | WebDavConfig | LocalConfig | SiteConfig) & { encrypted: boolean, mirror: boolean }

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
  albums: ReadonlyMap<Id, Album>
  shares: ReadonlyMap<Id, Share>
  apps: ReadonlyMap<Id, AllowedApp>
  /** A `primary` that names no existing backend reads as `FKN_BACKEND`. */
  storage: StorageSettings
}

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
