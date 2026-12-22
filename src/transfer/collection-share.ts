import type { Backend } from '../backends/port'
import type { Picked, Thumb } from '../domain/share-manifest'
import type { FileNode, Id, LibraryView, Replica, Share } from '../domain/types'
import type { Locks } from '../library/library'
import type { Parts } from './purge'
import type { LinkCopy } from './reshare'

import { buildManifest, encodeManifest, exposure, filesOfAlbum, filesOfFolder, fknCopy, originalOf } from '../domain/share-manifest'
import { FKN_BACKEND, SHARE_MAX_FILES } from '../domain/types'
import { pool } from '../library/sync'
import { errorCode, platformError } from '../platform/port'
import { createPackReader } from './packs'
import { leavingContents } from './policy'
import { copyForLink, fknOf, mayHavePlace, rekey } from './reshare'

/** `paused` once the account's uploads of this hour are used up. */
export type Progress = (done: number, total: number, paused?: boolean) => void

const PARALLEL = 3

const objectOf = (ref: { locator: string }): Replica => ({ backendId: FKN_BACKEND, locator: ref.locator, encrypted: true, storedSize: 0 })

const pick = (view: LibraryView, kind: Share['kind'], target: Id): { picked: Picked, name: string } => {
  const picked = kind === 'folder' ? filesOfFolder(view, target) : filesOfAlbum(view, target)
  const name = kind === 'folder' ? view.nodes.get(target)?.name : view.albums.get(target)?.name
  if (name === undefined || picked.files.length === 0) throw new Error(`There is nothing to share in this ${kind}.`)
  if (picked.files.length > SHARE_MAX_FILES) throw new Error(`A link holds at most ${SHARE_MAX_FILES} files.`)
  if (picked.folders.length > SHARE_MAX_FILES) throw new Error(`A link holds at most ${SHARE_MAX_FILES} folders.`)
  if ([...view.shares.values()].some(share => !share.ending && share.kind === kind && share.target === target)) {
    throw new Error(`This ${kind} already has a link.`)
  }
  return { picked, name }
}

/** The pictures of `picked` in one new object of their own, so a link never hands out a library pack's key. */
const storeLinkPack = async (parts: Parts, fkn: Backend, view: LibraryView, picked: Picked) => {
  const reader = createPackReader({ parts })
  const pictures = [...new Set(picked.files.map(file => file.contentId))]
    .flatMap(id => {
      const thumbs = view.contents.get(id)?.thumbs
      return thumbs ? [{ id, thumbs }] : []
    })
    .sort((a, b) => (a.thumbs.grid.pack < b.thumbs.grid.pack ? -1 : 1))
  const thumbs = new Map<Id, Thumb>()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let at = 0
  for (const { id, thumbs: { grid, tint } } of pictures) {
    const bytes = await reader.read(grid).catch(() => null)
    if (!bytes) continue
    thumbs.set(id, { offset: at, length: bytes.length, tint })
    chunks.push(bytes)
    at += bytes.length
  }
  return { thumbs, stored: chunks.length > 0 ? await fkn.put(new Blob(chunks)) : null }
}

const RATE_PAUSE_MS = 5 * 60_000
const RETRY_MS = 30_000
const RETRIES = 10

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Makes a link to a folder or an album as it is now: an FKN copy of every file that has none, or without `places` a bare
 * copy of each that says where it was taken, the link's own pack of pictures, the manifest, then one commit. Once the
 * account's uploads of this hour are used up it goes on by itself when there are some again, and with copies made it
 * waits out a storage that is away for some minutes. When a step fails, every object this call stored for the link is
 * removed and nothing is committed; the FKN copies that the settings ask for stay as ordinary copies.
 * `alone` runs the last part, which must not run while another link is ending.
 */
export const createShare = async (
  parts: Parts & { now: () => number, sleep?: (ms: number) => Promise<void> },
  { kind, target, places = false }: { kind: Share['kind'], target: Id, places?: boolean },
  onProgress?: Progress,
  alone: <T>(run: () => Promise<T>) => Promise<T> = run => run(),
): Promise<Id> => {
  const { library } = parts
  const fkn = fknOf(parts)
  const stored: Replica[] = []
  const copies = new Map<Id, LinkCopy>()
  const ready = new Set<Id>()

  const discard = (used: ReadonlySet<string> = new Set()) =>
    pool(stored.filter(replica => !used.has(replica.locator)), PARALLEL, replica => fkn.remove(replica).catch(() => {}))

  /** One file for each content that is not ready. */
  const waiting = (view: LibraryView): FileNode[] =>
    [...new Map(pick(view, kind, target).picked.files.map(file => [file.contentId, file])).values()].filter(({ contentId }) => {
      const content = view.contents.get(contentId)
      return !ready.has(contentId) && (!fknCopy(view, contentId) || (!places && content !== undefined && mayHavePlace(content)))
    })

  const prepare = async ({ contentId, name }: FileNode) => {
    const content = library.view().contents.get(contentId)
    const copy = content && await copyForLink(parts, content, name, places)
    if (!copy) return
    stored.push(copy.replica)
    copies.set(contentId, copy)
  }

  /** Those of `copies` the link needs: a content can have got an FKN copy meanwhile, and has only one. */
  const needed = () => new Map([...copies].filter(([contentId, { id }]) => id !== contentId || !fknCopy(library.view(), id)))

  const patiently = async <T>(run: () => Promise<T>, total: number): Promise<T> => {
    for (let failures = 0; ;) {
      // Rejects once the session is closed: what is stored from then on would go to whoever signed in next.
      await library.commit([])
      try {
        return await run()
      } catch (error) {
        const paused = errorCode(error) === 'rate'
        const away = errorCode(error) === 'unavailable' && stored.length > 0 && ++failures <= RETRIES
        if (!paused && !away) throw error
        onProgress?.(ready.size, total, paused)
        await (parts.sleep ?? sleep)(paused ? RATE_PAUSE_MS : RETRY_MS)
      }
    }
  }

  /** Stores the list and commits the link, or answers `null` when it has to be done again for what has changed meanwhile. */
  const finish = async (): Promise<Id | null> => {
    const view = library.view()
    const { picked, name } = pick(view, kind, target)
    if (waiting(view).length > 0) return null
    const own = needed()
    const pack = await storeLinkPack(parts, fkn, view, picked)
    if (pack.stored) stored.push(pack.stored.replica)
    const packRef = pack.stored && { locator: pack.stored.replica.locator, key: pack.stored.key }
    const madeAt = parts.now()
    const manifest = buildManifest(view, { kind, name, madeAt, picked, pack: packRef, thumbs: pack.thumbs, copies: own, places })
    const sealed = await fkn.put(new Blob([encodeManifest(manifest)]))
    stored.push(sealed.replica)
    await library.sync()
    if (needed().size < own.size) return null
    const locators = new Map(picked.files.map((file, index) => [file.contentId, manifest.files[index]?.locator ?? '']))
    const id = crypto.randomUUID()
    await library.commit([
      ...[...own].flatMap(([contentId, copy]) => (locators.has(contentId) ? copy.drafts : [])),
      {
        e: 'share',
        id,
        g: 'info',
        v: {
          kind, target, name: manifest.name, madeAt, count: manifest.files.length,
          manifest: { locator: sealed.replica.locator, key: sealed.key }, pack: packRef,
          exposed: [...locators].map(([contentId, locator]) => [own.get(contentId)?.id ?? contentId, locator]),
          ...(places ? { places } : {}),
        },
      },
    ])
    await discard(new Set([sealed.replica.locator, ...packRef ? [packRef.locator] : [], ...locators.values()]))
    return id
  }

  try {
    for (;;) {
      for (let files = waiting(library.view()); files.length > 0; files = waiting(library.view())) {
        const total = ready.size + files.length
        // Those not on FKN first: when their storage is away, that shows before anything is stored for the others.
        const elsewhere = files.filter(({ contentId }) => !fknCopy(library.view(), contentId))
        await pool(elsewhere.length > 0 ? elsewhere : files, PARALLEL, async file => {
          await patiently(() => prepare(file), total)
          ready.add(file.contentId)
          onProgress?.(ready.size, total)
        })
      }
      const id = await patiently(() => alone(finish), ready.size)
      if (id !== null) return id
    }
  } catch (error) {
    await discard()
    throw error
  }
}

/** Whether a failure is about one copy alone. After any other, such as the end of the session, nothing more may be stored. */
const isOfOne = (error: unknown) => ['quota', 'not-found'].includes(errorCode(error) ?? '')

// The copies of a deleted file go by themselves. A bare copy is leaving only because this link ends, which takes it along.
const isDue = (view: LibraryView, [contentId, locator]: Share['exposed'][number]) =>
  fknCopy(view, contentId)?.locator === locator && !exposure(view).has(contentId)
    && (originalOf(contentId) !== null || !leavingContents(view).has(contentId))

/**
 * Stores again under a fresh key, or removes when it is a bare one, every copy an ending link listed that is still the
 * content's FKN copy and that no other live link names, then deletes the link for good. A copy another live link names is
 * left: ending that link handles it. One that has no room or is not there holds up no other: it rejects at the end.
 */
export const finishEnding = async (parts: Parts, shareId: Id, onProgress?: Progress): Promise<void> => {
  const { library } = parts
  const share = library.view().shares.get(shareId)
  if (!share?.ending) return
  const todo = share.exposed.filter(pair => isDue(library.view(), pair))
  let done = 0
  const failures: unknown[] = []
  await pool(todo, PARALLEL, async pair => {
    try {
      if (isDue(library.view(), pair)) await rekey(parts, pair[0])
      onProgress?.(++done, todo.length)
    } catch (error) {
      if (!isOfOne(error)) throw error
      failures.push(error)
    }
  })
  if (failures.length > 0) throw failures[0]
  if (!share.exposed.some(pair => isDue(library.view(), pair))) await library.commit([{ e: 'share', id: shareId, g: 'dead', v: true }])
}

/** Ends a link: its manifest and pack are deleted first, so it stops opening at once, then `finishEnding`. */
export const endShare = async (parts: Parts, shareId: Id, onProgress?: Progress): Promise<void> => {
  const share = parts.library.view().shares.get(shareId)
  if (!share) throw platformError('not-found', 'This link is gone.')
  if (!share.ending) {
    const fkn = fknOf(parts)
    await Promise.all([share.manifest, ...share.pack ? [share.pack] : []].map(ref => fkn.remove(objectOf(ref))))
    await parts.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
  }
  await finishEnding(parts, shareId, onProgress)
}

/** Finishes every link left ending, by a tab closed half way or by another device. One context at a time. */
export const resumeEnding = async (parts: Parts, locks?: Locks): Promise<void> => {
  const libraryId = parts.library.libraryId()
  if (libraryId === null) return
  const run = async () => {
    for (const share of parts.library.view().shares.values()) {
      if (share.ending) await finishEnding(parts, share.id).catch((error: unknown) => {
        if (!isOfOne(error)) throw error
      })
    }
  }
  if (locks) await locks.tryRun(`drive:shares:${libraryId}`, run)
  else await run()
}
