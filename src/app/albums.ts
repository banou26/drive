import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Library } from '../library/library'

import { validName } from '../domain/name'
import { isFile } from '../domain/types'

/** The album commands. Each is one commit, and resolves once it is stored. */
export type Albums = {
  create: (name: string, fileIds?: readonly Id[]) => Promise<Id>
  rename: (id: Id, name: string) => Promise<void>
  /** Deletes the album for good. Its files are untouched. */
  remove: (id: Id) => Promise<void>
  /** Adds the files not already in it. */
  add: (id: Id, fileIds: readonly Id[]) => Promise<void>
  take: (id: Id, fileIds: readonly Id[]) => Promise<void>
  /** `null` goes back to the first item. */
  setCover: (id: Id, fileId: Id | null) => Promise<void>
}

const refuse = (message: string): Promise<never> => Promise.reject(new Error(message))

export const createAlbums = (library: Library, options: { now: () => number, newId?: () => Id }): Albums => {
  const newId = options.newId ?? (() => crypto.randomUUID())
  const albumOf = (id: Id) => library.view().albums.get(id)
  const named = <T>(name: string, change: (valid: string) => Promise<T>): Promise<T> => {
    const valid = validName(name)
    return valid === null ? refuse('That name cannot be used.') : change(valid)
  }
  const existing = (id: Id, drafts: () => Draft[]) => (albumOf(id) ? library.commit(drafts()) : refuse('That album is gone.'))
  const additions = (id: Id, fileIds: readonly Id[], at: number): Draft[] => {
    const { nodes, albums } = library.view()
    const items = albums.get(id)?.items
    const isNewFile = (fileId: Id) => {
      const node = nodes.get(fileId)
      return node !== undefined && isFile(node) && !items?.has(fileId)
    }
    return [...new Set(fileIds)].filter(isNewFile).map(fileId => ({ e: 'album', id, g: 'item', k: fileId, v: at }))
  }

  return {
    create: (name, fileIds = []) => named(name, async valid => {
      const id = newId()
      const createdAt = options.now()
      await library.commit([{ e: 'album', id, g: 'info', v: { name: valid, createdAt } }, ...additions(id, fileIds, createdAt)])
      return id
    }),
    rename: (id, name) => named(name, valid => {
      const album = albumOf(id)
      if (!album) return refuse('That album is gone.')
      return library.commit([{ e: 'album', id, g: 'info', v: { name: valid, createdAt: album.createdAt } }])
    }),
    remove: id => existing(id, () => [{ e: 'album', id, g: 'dead', v: true }]),
    add: (id, fileIds) => existing(id, () => additions(id, fileIds, options.now())),
    take: (id, fileIds) => existing(id, () =>
      [...new Set(fileIds)].filter(fileId => albumOf(id)?.items.has(fileId)).map(fileId => ({ e: 'album', id, g: 'item', k: fileId, v: null }))),
    setCover: (id, fileId) => existing(id, () => [{ e: 'album', id, g: 'cover', v: fileId }]),
  }
}
