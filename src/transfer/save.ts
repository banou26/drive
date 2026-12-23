import type { Backend } from '../backends/port'
import type { Sha256 } from '../crypto/sha256'
import type { Draft } from '../domain/ops'
import type { FileNode, Id, LibraryView } from '../domain/types'
import type { Library } from '../library/library'

import { sealedSize } from '../backends/fkn'
import { tagOf } from '../backends/place'
import { createSha256 } from '../crypto/sha256'
import { MAX_NAME, safeName } from '../domain/name'
import { childrenOf } from '../domain/tree'
import { FKN_BACKEND, isFile } from '../domain/types'
import { errorCode, platformError } from '../platform/port'
import { foldersUnder, liveFolder, mimeOf, newFolder } from './plan'
import { isAdded, pass, targetsOf, withHeld } from './policy'
import { drop } from './reconcile'

/** A file an app hands over. `path` names it from the app's own folder, with `/` between the folders and the name. */
export type HandedFile = {
  path: string
  size: number
  modifiedAt: number
  type?: string
  /** All of the bytes from `start` up to `end`. */
  read: (start: number, end: number) => Promise<Uint8Array>
}

/** A saved file's id, and that of the first folder in its path, `null` when it has none. */
export type SavedFile = { id: Id, folder: Id | null }

const PIECE = 8 * 1_048_576
const RATE_PAUSE_MS = 5 * 60_000

const bytesOf = (file: HandedFile, hash: Sha256): ReadableStream<Uint8Array> => {
  let at = 0
  return new ReadableStream({
    pull: async controller => {
      if (at === file.size) return controller.close()
      const end = Math.min(file.size, at + PIECE)
      const bytes = await file.read(at, end)
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== end - at) throw platformError('invalid', 'The app gave other bytes than asked for.')
      at = end
      hash.update(bytes)
      controller.enqueue(bytes)
    },
  }, { highWaterMark: 0 })
}

/** A name Drive accepts. One that is too long is cut before its extension and gets a tag, or two that begin alike would be one file. */
const nameOf = (name: string): string => {
  const whole = safeName(name, Infinity)
  if (whole.length <= MAX_NAME) return whole
  const end = ` (${tagOf(whole)})${/\.[^. ]{1,20}$/.exec(whole)?.[0] ?? ''}`
  return `${safeName(whole, MAX_NAME - end.length)}${end}`
}

/** The folders and the name in a path, each one Drive accepts. */
const partsOf = (path: string) => {
  const names = path.split('/').filter(name => name !== '' && name !== '.' && name !== '..').map(nameOf)
  return { folders: names.slice(0, -1), name: names.at(-1) ?? 'file' }
}

/** Whether the file has a copy on storage that the person has. */
export const isKept = (view: LibraryView, { contentId }: FileNode): boolean => {
  const content = view.contents.get(contentId)
  return content !== undefined && withHeld(view, content).replicas.some(({ backendId }) => isAdded(view, backendId))
}

/**
 * Where a file of the app belongs in this view: its folder, with the drafts that make what is missing of it, and `there`,
 * a file already at that place with the same size and date or, once its hash is known, the same bytes. `null` when the app
 * is not allowed.
 */
const placeIn = (view: LibraryView, app: { id: Id, name: string }, file: HandedFile, context: { now: number, newId: () => Id }, sha256?: string) => {
  const allowed = view.apps.get(app.id)
  if (!allowed) return null
  const { folders, name } = partsOf(file.path)
  const own = allowed.folder !== null && liveFolder(view, allowed.folder) ? allowed.folder : null
  const root = own ?? context.newId()
  const under = foldersUnder(view, root, context)
  const folder = folders.length > 0 ? under.at(folders.slice(0, 1)) : null
  const parent = under.at(folders)
  const there = childrenOf(view, parent).find(node => {
    if (!isFile(node) || node.name !== name || node.trashedAt !== null) return false
    const content = view.contents.get(node.contentId)
    const isSame = node.modifiedAt === file.modifiedAt || (sha256 !== undefined && content?.sha256 === sha256)
    return isSame && content?.size === file.size && isKept(view, node)
  })
  const made: Draft[] = own === null ? [...newFolder(root, app.name, null, context.now), { e: 'app', id: app.id, g: 'folder', v: root }] : []
  return { parent, name, drafts: [...made, ...under.drafts], there: there && { id: there.id, folder }, folder }
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted()
  const timer = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => {
    clearTimeout(timer)
    reject(signal.reason as Error)
  }, { once: true })
})

type SaveOptions = {
  now: () => number
  newId?: () => Id
  signal?: AbortSignal
  onProgress?: (loaded: number) => void
  sleep?: typeof pause
}

/** Stores the bytes, and begins again when the account's uploads of the hour are used up and there are some again. */
const store = async ({ library, fkn }: { library: Library, fkn: Backend }, file: HandedFile, { signal, onProgress, sleep = pause }: SaveOptions) => {
  for (;;) {
    // Rejects once the session is closed: what is stored from then on would go to whoever signed in next.
    await library.commit([])
    const hash = createSha256()
    try {
      const { replica, key } = await fkn.put({ size: file.size, stream: bytesOf(file, hash) }, { signal, onProgress })
      return { replica, key, sha256: hash.digest() }
    } catch (error) {
      if (errorCode(error) !== 'rate') throw error
    }
    await sleep(RATE_PAUSE_MS, signal)
  }
}

/**
 * Stores a file of an app on FKN storage, in the folder that is the app's own, which it makes when there is none. When the
 * person's settings keep files elsewhere, Drive's page brings it there later. One that is there already is answered in its
 * place. `null` when the app is not allowed, or was not any more once the bytes were stored. The library has to be read
 * just before. `room` is how many bytes still fit on FKN storage.
 */
export const saveFile = async (
  parts: { library: Library, fkn: Backend, room: () => Promise<number> },
  app: { id: Id, name: string },
  file: HandedFile,
  options: SaveOptions,
): Promise<SavedFile | null> => {
  const { library, fkn } = parts
  const { signal } = options
  const context = { now: options.now(), newId: options.newId ?? (() => crypto.randomUUID()) }
  /** One that is there may be of another save, which is not stored itself yet. */
  const stay = async (there: SavedFile) => {
    await library.commit([])
    return there
  }
  const before = placeIn(library.view(), app, file, context)
  if (!before) return null
  if (before.there) return stay(before.there)
  if (sealedSize(file.size) > await parts.room()) throw platformError('quota', 'This file does not fit.')

  const stored = await store(parts, file, options)
  const blob = { size: file.size, mime: mimeOf(file), key: stored.key, sha256: stored.sha256 }
  const [nodeId, contentId] = [context.newId(), context.newId()]

  // That can have taken hours, in which the person may have moved the folder, deleted it or taken their yes back.
  await library.sync()
  const after = placeIn(library.view(), app, file, context, stored.sha256)
  if (!after || after.there || signal?.aborted) {
    await drop(library, fkn, { id: contentId, ...blob, replicas: [] }, stored.replica)
    signal?.throwIfAborted()
    return after?.there ? stay(after.there) : null
  }
  const { backendId, ...replica } = stored.replica
  await library.commit([
    ...after.drafts,
    { e: 'content', id: contentId, g: 'blob', v: blob },
    { e: 'content', id: contentId, g: 'replica', k: backendId, v: replica },
    ...(targetsOf(library.view()).includes(FKN_BACKEND) ? [] : [pass(contentId, FKN_BACKEND, true)]),
    { e: 'file', id: nodeId, g: 'born', v: context.now },
    { e: 'file', id: nodeId, g: 'name', v: after.name },
    { e: 'file', id: nodeId, g: 'parent', v: after.parent },
    { e: 'file', id: nodeId, g: 'body', v: { contentId, modifiedAt: file.modifiedAt } },
  ])
  return { id: nodeId, folder: after.folder }
}
