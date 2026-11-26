import type { Draft } from '../domain/ops'
import type { Id, LibraryView, Node } from '../domain/types'
import type { Library } from '../library/library'

import { isTrashed, parentOf, subtreeOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'

export type Actions = {
  createFolder: (parentId: Id | null, name: string) => Promise<Id>
  rename: (id: Id, name: string) => Promise<void>
  move: (ids: readonly Id[], parentId: Id | null) => Promise<void>
  star: (ids: readonly Id[], starred: boolean) => Promise<void>
  trash: (ids: readonly Id[]) => Promise<void>
  restore: (ids: readonly Id[]) => Promise<void>
  /** Marks a file shared, once. Refused for a folder or a file with no FKN copy, the only copy a link can reach. */
  share: (id: Id) => Promise<void>
}

const MAX_NAME = 255

const isControl = (char: string) => {
  const code = char.charCodeAt(0)
  return code < 0x20 || (code >= 0x7F && code <= 0x9F)
}

/** The trimmed name when it can name a node: 1 to 255 characters, no `/` and no control character. Else `null`. */
export const validName = (name: string): string | null => {
  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_NAME || trimmed.includes('/')) return null
  return Array.from(trimmed).some(isControl) ? null : trimmed
}

const entity = (node: Node) => (isFile(node) ? 'file' : 'folder')

const liveFolder = (view: LibraryView, id: Id | null) => {
  if (id === null) return true
  const node = view.nodes.get(id)
  return node !== undefined && !isFile(node) && !isTrashed(view, id)
}

const refuse = (message: string) => Promise.reject(new Error(message))

/** The library's commands. Each is one commit, and resolves once it is stored. */
export const createActions = (library: Library, options: { now: () => number, newId?: () => Id }): Actions => {
  const newId = options.newId ?? (() => crypto.randomUUID())
  const nodes = (ids: readonly Id[]) => {
    const view = library.view()
    return [...new Set(ids)].flatMap(id => view.nodes.get(id) ?? [])
  }
  const each = (ids: readonly Id[], draft: (node: Node) => Draft[]) => library.commit(nodes(ids).flatMap(draft))

  return {
    createFolder: async (parentId, name) => {
      const valid = validName(name)
      if (valid === null) return refuse('That name cannot be used.')
      if (!liveFolder(library.view(), parentId)) return refuse('That folder is gone.')
      const id = newId()
      await library.commit([
        { e: 'folder', id, g: 'born', v: options.now() },
        { e: 'folder', id, g: 'name', v: valid },
        { e: 'folder', id, g: 'parent', v: parentId },
      ])
      return id
    },
    rename: (id, name) => {
      const valid = validName(name)
      if (valid === null) return refuse('That name cannot be used.')
      return each([id], node => [{ e: entity(node), id: node.id, g: 'name', v: valid }])
    },
    move: (ids, parentId) => {
      const view = library.view()
      if (!liveFolder(view, parentId)) return refuse('That folder is gone.')
      if (parentId !== null && subtreeOf(view, ids).includes(parentId)) return refuse('A folder cannot go inside itself.')
      return each(ids, node => [{ e: entity(node), id: node.id, g: 'parent', v: parentId }])
    },
    star: (ids, starred) => each(ids, node => [{ e: entity(node), id: node.id, g: 'star', v: starred }]),
    trash: ids => {
      const at = options.now()
      return each(ids, node => [{ e: entity(node), id: node.id, g: 'trash', v: at }])
    },
    restore: ids => {
      const view = library.view()
      const restored = new Set(ids)
      // Whether the node would still sit under a trashed folder: one restored with it lifts everything below itself.
      const stranded = (id: Id): boolean => {
        for (let at = parentOf(view, id); at !== null; at = parentOf(view, at)) {
          if (restored.has(at)) return false
          if (view.nodes.get(at)?.trashedAt != null) return true
        }
        return false
      }
      return each(ids, node => [
        { e: entity(node), id: node.id, g: 'trash', v: null },
        ...(stranded(node.id) ? [{ e: entity(node), id: node.id, g: 'parent', v: null } as Draft] : []),
      ])
    },
    share: id => {
      const view = library.view()
      const node = view.nodes.get(id)
      if (!node || !isFile(node)) return refuse('Only a file can be shared.')
      const content = view.contents.get(node.contentId)
      if (!content?.replicas.some(replica => replica.backendId === FKN_BACKEND)) return refuse('This file cannot be shared.')
      if (node.sharedAt !== null) return Promise.resolve()
      return library.commit([{ e: 'file', id, g: 'share', v: options.now() }])
    },
  }
}
