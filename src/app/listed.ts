import type { CrawledFile } from '../domain/crawl'
import type { Draft } from '../domain/ops'
import type { Id } from '../domain/types'
import type { Parts } from '../transfer/purge'
import type { CrawlStore } from './crawl'
import type { ProviderCommands } from './providers'

import {
  adoptedNodeOf, crawledFileId, crawledFolderId, crawlLocatorOf, filterCrawledEntries, holdsDrives, listedFiles, normalizeCrawlPath, onlyReadable,
} from '../domain/crawl'
import { copyName, safeName, validName } from '../domain/name'
import { childrenOf, parentOf, pathOf } from '../domain/tree'
import { isFile } from '../domain/types'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import { foldersUnder, heldAt, marksOf, mimeOf, newFile } from '../transfer/plan'
import { liesHere, pass, placeFor, targetsOf } from '../transfer/policy'

/** A file on added storage that Drive only lists, or a folder there, which stands for the files listed in it. */
export type Listed = { backendId: Id, path: string, folder: boolean }

/** What a person does with files that Drive only lists. Each rejects with one line on what failed, once the rest is done. */
export type ListedCommands = {
  rename: (items: readonly Listed[], name: string) => Promise<void>
  /**
   * Moves into the folder at `path`: on their own storage where that has it, else into the one of Drive, `id`. There Drive
   * takes them over, and the originals go once every storage of the settings has a copy. Answers how to undo it, but not
   * for what Drive took over.
   */
  move: (items: readonly Listed[], into: { path: string, id?: Id | null }) => Promise<(() => Promise<unknown>) | null>
  /** Makes a copy beside the file, on the same storage. */
  copy: (item: Listed) => Promise<void>
  /** Removes the files, into the service's own trash where it has one. */
  remove: (items: readonly Listed[]) => Promise<void>
  /** Makes files of Drive of them, at their own paths, and answers those. The bytes stay where they are, and nowhere else. */
  take: (items: readonly Listed[], options?: { starred?: boolean }) => Promise<Id[]>
  /**
   * Makes a copy beside a file of Drive. The two share the stored bytes, but not where a person can change those: a file
   * that is nowhere else than on storage they added is copied there.
   */
  duplicate: (fileId: Id) => Promise<void>
}

type Deps = Parts & {
  now: () => number
  crawl: Pick<CrawlStore, 'view' | 'change' | 'refresh'>
  track: ProviderCommands['track']
  newId?: () => Id
}

type Move = Listed & { to: string }

const AT_ONCE = 4

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)
const isIn = (path: string, folder: string) => path.startsWith(`${folder}/`)

const goneLine = (path: string) => new Error(`"${nameOf(path)}" has changed or is gone.`)

const lineOf = ({ path, to = path }: { path: string, to?: string }, error: unknown): unknown => {
  const code = errorCode(error)
  if (code === 'invalid') return new Error(`"${nameOf(to)}" is already there.`)
  if (code === 'denied') return new Error('This storage refused access. Look at it in Storage.')
  return code === 'not-found' ? goneLine(path) : error
}

export const createListed = ({ library, backends, seed, crawl, track, now, newId = () => crypto.randomUUID() }: Deps): ListedCommands => {
  const queues = new Map<Id, Promise<unknown>>()

  const filesOf = (backendId: Id): readonly CrawledFile[] => listedFiles(library.view(), crawl.view()).get(backendId) ?? []
  const filesIn = ({ backendId, path, folder }: Listed) => filesOf(backendId).filter(file => (folder ? isIn(file.path, path) : file.path === path))

  const storeOf = (backendId: Id) => {
    const store = backends().get(backendId)?.crawl
    if (!store) throw new Error('This storage is not available here.')
    return store
  }

  /** One command after another on each storage: a file is not taken over while it moves. */
  const queued = <T>(backendId: Id, run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(backendId) ?? Promise.resolve()).then(run)
    queues.set(backendId, next)
    return next
  }

  /**
   * Runs `act` on all of them, once it is known what other devices did: one of these may be a file of Drive by now, which
   * is no longer listed. What failed shows that the list is old, so that storage is scanned again.
   */
  const each = async <T extends Listed & { to?: string }>(items: readonly T[], act: (item: T) => Promise<void>) => {
    const failed: { item: T, error: unknown }[] = []
    await Promise.all([...new Set(items.map(item => item.backendId))].map(backendId => queued(backendId, () => {
      const synced = library.sync()
      return pool(items.filter(item => item.backendId === backendId), AT_ONCE, item => track({
        rowId: item.folder ? crawledFolderId(item.path) : crawledFileId(backendId, item.path),
        contentId: null,
        name: nameOf(item.path),
        backendId,
      }, () => synced.then(() => {
        if (library.status() !== 'ready') throw new Error('Storage cannot be reached.')
        return act(item)
      })).catch((error: unknown) => {
        failed.push({ item, error })
      }))
    })))
    for (const id of new Set(failed.map(({ item }) => item.backendId))) void crawl.refresh(id).catch(() => {})
    const [first] = failed
    if (!first) return
    throw failed.length === 1 ? lineOf(first.item, first.error) : new Error(`${failed.length} of ${items.length} items could not be changed.`)
  }

  /** Whether Drive has something of its own at `path` or in the folder there, also a copy that is still to be removed. */
  const hasDrives = (backendId: Id, path: string) => {
    const view = library.view()
    const entry = view.backends.get(backendId)
    return entry !== undefined && holdsDrives(entry, view, path)
  }

  const moveOne = async (move: Move) => {
    const { backendId, path, folder, to } = move
    const store = storeOf(backendId)
    const files = filesIn(move)
    if (folder && hasDrives(backendId, path)) throw new Error(`Drive keeps its own files in "${nameOf(path)}".`)
    // Whoever still removes a copy from there could not tell it from this file.
    if (hasDrives(backendId, to)) throw platformError('invalid', `${to} is taken.`)
    if (folder) await store.moveFolder?.(path, to)
    else if (files[0]) await store.move(path, to, files[0].size)
    else throw goneLine(path)
    const isOld = (file: CrawledFile) => (folder ? isIn(file.path, path) : file.path === path)
    // A scan that goes on meanwhile can have read each of the two places before the move or after it.
    crawl.change(backendId, found => {
      const moved = new Map([...files, ...found.filter(isOld)].map(file => {
        const at = `${to}${file.path.slice(path.length)}`
        return [at, { ...file, path: at }]
      }))
      return [...found.filter(file => !isOld(file) && !moved.has(file.path)), ...moved.values()]
    })
  }

  const moveAll = async (moves: readonly Move[]) => {
    const real = moves.filter(({ path, to }) => path !== to)
    if (real.some(({ to }) => normalizeCrawlPath(to) === null)) throw new Error('That name cannot be used.')
    if (real.some(({ path, folder, to }) => folder && isIn(to, path))) throw new Error('A folder cannot go inside itself.')
    const jobs = real.flatMap((move): Move[] => (move.folder && !storeOf(move.backendId).moveFolder
      ? filesIn(move).map(({ path }) => ({ ...move, folder: false, path, to: `${move.to}${path.slice(move.path.length)}` }))
      : [move]))
    await each(jobs, moveOne)
    return () => each(jobs.map(({ path, to, ...item }) => ({ ...item, path: to, to: path })), moveOne)
  }

  /** The files that `item` stands for, as they are on the storage now. */
  const look = async (item: Listed): Promise<readonly CrawledFile[]> => {
    const store = storeOf(item.backendId)
    if (item.folder) {
      const found = await store.list(item.path)
      const view = library.view()
      const entry = view.backends.get(item.backendId)
      return entry ? filterCrawledEntries(entry, view, found) : []
    }
    const { size } = await store.open(item.path)
    return [{ path: item.path, size, modified: filesIn(item)[0]?.modified ?? now() }]
  }

  /**
   * Makes files of Drive of them. `into` is the folder there that they move to, which takes every storage of the settings to
   * have a copy before the original goes. Without one each stays where it is, on its storage alone and in its folders.
   */
  const takeAll = async (items: readonly Listed[], { into, starred }: { into?: Id | null, starred?: boolean }): Promise<Id[]> => {
    const ids: Id[] = []
    const stored: Promise<void>[] = []
    const take = async (item: Listed) => {
      const { backendId } = item
      const found = await look(item)
      if (found.length === 0) throw goneLine(item.path)
      const { hash } = storeOf(backendId)
      const hashes = new Map<string, string>()
      if (hash) await pool(found, AT_ONCE, async ({ path, size }) => void hashes.set(path, await hash(path, size)))
      const view = library.view()
      if (into !== undefined && adoptedNodeOf(view, backendId, item.path)) throw goneLine(item.path)
      const targets = targetsOf(view)
      const folders = foldersUnder(view, into ?? null, { now: now(), newId })
      const drafts = found.flatMap((file): Draft[] => {
        // Another device may have done the same by now.
        const there = into === undefined ? adoptedNodeOf(view, backendId, file.path)?.id : undefined
        const [id, contentId] = [there ?? newId(), newId()]
        ids.push(id)
        const star: Draft[] = starred ? [{ e: 'file', id, g: 'star', v: true }] : []
        if (there) return star
        const names = file.path.slice(into === undefined ? 0 : folderOf(item.path).length).split('/').map(name => validName(name) ?? safeName(name))
        const elsewhere = targets.filter(target => target !== backendId)
        const locator = crawlLocatorOf(view.backends.get(backendId), file.path)
        return [
          ...heldAt(contentId, { size: file.size, mime: mimeOf({}), sha256: hashes.get(file.path) }, { backendId, locator }),
          ...newFile({ id, contentId, name: names.at(-1) ?? 'file', parentId: folders.at(names.slice(0, -1)), modifiedAt: file.modified, addedAt: now() }),
          ...(into === undefined ? elsewhere.map((k): Draft => ({ e: 'content', id: contentId, g: 'omit', k, v: true })) : []),
          ...(into !== undefined ? [pass(contentId, backendId, true)] : []),
          ...(view.backends.get(backendId)?.kind === 'local' ? [liesHere(contentId, backendId, seed)] : []),
          ...star,
        ]
      })
      const storing = library.commit([...folders.drafts, ...drafts])
      // It is waited for with the others, once all of them are looked at.
      storing.catch(() => {})
      stored.push(storing)
      const taken = new Set(found.map(({ path }) => path))
      crawl.change(backendId, files => files.filter(({ path }) => !taken.has(path)))
    }
    await each(items, take).finally(() => Promise.all(stored))
    return ids
  }

  return {
    rename: async (items, name) => {
      const valid = validName(name)
      if (valid === null) throw new Error('That name cannot be used.')
      const moves = items.map(item => ({ ...item, to: `${folderOf(item.path)}${valid}` }))
      // Where files move one by one the two folders would become one, which nothing takes apart again.
      const isTaken = ({ backendId, path, to }: Move) =>
        path !== to && (hasDrives(backendId, to) || filesOf(backendId).some(file => isIn(file.path, to)))
      if (moves.some(isTaken)) throw new Error(`"${valid}" is already there.`)
      await moveAll(moves)
    },
    move: async (items, { path, id }) => {
      const hasFolder = ({ backendId }: Listed) => path === '' || filesOf(backendId).some(file => isIn(file.path, path))
      const [here, elsewhere] = [items.filter(hasFolder), items.filter(item => !hasFolder(item))]
      if (elsewhere.length > 0 && id === undefined) throw new Error('That folder is gone.')
      const undo = await moveAll(here.map(item => ({ ...item, to: path === '' ? nameOf(item.path) : `${path}/${nameOf(item.path)}` })))
      if (elsewhere.length > 0) await takeAll(elsewhere, { into: id })
      return elsewhere.length > 0 ? null : undo
    },
    copy: async item => {
      const [folder, name] = [folderOf(item.path), nameOf(item.path)]
      const listed = new Set(filesOf(item.backendId).map(({ path }) => path))
      const isTaken = (path: string) => listed.has(path) || hasDrives(item.backendId, path)
      await each([{ ...item, to: `${folder}${copyName(name, copy => isTaken(`${folder}${copy}`))}` }], async ({ backendId, path, to }) => {
        const [file] = filesIn(item)
        if (!file) throw goneLine(path)
        await storeOf(backendId).copy(path, to)
        crawl.change(backendId, files => [...files, { ...file, path: to, modified: now() }])
      })
    },
    remove: async items => {
      const files = items.flatMap(item => filesIn(item).map(file => ({ ...file, backendId: item.backendId, folder: false })))
      await each(files, async item => {
        const { backendId, path, size } = item
        if (filesIn(item).length === 0) throw goneLine(path)
        await storeOf(backendId).remove(path, size)
        crawl.change(backendId, listed => listed.filter(file => file.path !== path))
      })
    },
    take: (items, options = {}) => takeAll(items, options),
    duplicate: async fileId => {
      const view = library.view()
      const node = view.nodes.get(fileId)
      const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
      if (!node || !isFile(node) || !content) throw new Error('This file is gone.')
      const siblings = childrenOf(view, parentOf(view, fileId)).filter(({ trashedAt }) => trashedAt === null)
      const name = copyName(node.name, taken => siblings.some(each => each.name === taken))
      const only = onlyReadable(content)
      const path = [...pathOf(view, fileId).slice(0, -1).map(each => each.name), name].join('/')
      const move = only && backends().get(only.backendId)?.move
      if (only && !move) throw new Error('This storage is not available here.')
      const copy = only && move ? await move(only, placeFor(view, only.backendId, { path }), content.sha256) : null
      const contentId = copy ? newId() : content.id
      await library.commit([
        ...(copy ? [...heldAt(contentId, content, copy), ...marksOf(contentId, content)] : []),
        // Drive made it where it belongs on a storage of the settings, so there it stays.
        ...(copy && targetsOf(view).includes(copy.backendId) ? [pass(contentId, copy.backendId, false)] : []),
        ...newFile({ id: newId(), contentId, name, parentId: parentOf(view, fileId), modifiedAt: node.modifiedAt, addedAt: now() }),
      ])
    },
  }
}
