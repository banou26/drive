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

/** One stored copy of a content's bytes. `range` addresses a slice of a shared pack object. */
export type Replica = {
  backendId: string
  locator: string
  encrypted: boolean
  storedSize: number
  range?: [offset: number, length: number]
}

/** The bytes behind one or more file nodes. `key` opens every encrypted replica. */
export type Content = {
  id: Id
  size: number
  /** As declared at upload. Never trusted for rendering, see `sniff.ts`. */
  mime: string
  key: string
  sha256?: string
  replicas: Replica[]
}

/** What the UI reads. A new object per change; the maps inside are never mutated after it is published. */
export type LibraryView = {
  rev: number
  nodes: ReadonlyMap<Id, Node>
  contents: ReadonlyMap<Id, Content>
}

export const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
