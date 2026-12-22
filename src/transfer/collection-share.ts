import type { Backend } from '../backends/port'
import type { Picked, Thumb } from '../domain/share-manifest'
import type { Id, LibraryView, Replica, Share } from '../domain/types'
import type { Locks } from '../library/library'
import type { Parts } from './purge'

import { buildManifest, encodeManifest, exposure, filesOfAlbum, filesOfFolder, fknCopy } from '../domain/share-manifest'
import { FKN_BACKEND, SHARE_MAX_FILES } from '../domain/types'
import { pool } from '../library/sync'
import { platformError } from '../platform/port'
import { createPackReader } from './packs'
import { leavingContents } from './policy'
import { replicate } from './reconcile'
import { rekey } from './reshare'

export type Progress = (done: number, total: number) => void

const PARALLEL = 3

const fknOf = (parts: Parts): Backend => {
  const fkn = parts.backends().get(FKN_BACKEND)
  if (!fkn) throw platformError('not-found', 'FKN storage is not available here.')
  return fkn
}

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

/**
 * Makes a link to a folder or an album as it is now: an FKN copy of every file that has none, the link's own pack of
 * pictures, the manifest, then one commit. When a step fails, every object this call stored is removed and nothing is
 * committed; the FKN copies made stay as ordinary copies.
 */
export const createShare = async (
  parts: Parts & { now: () => number },
  { kind, target }: { kind: Share['kind'], target: Id },
  onProgress?: Progress,
): Promise<Id> => {
  const { library } = parts
  const fkn = fknOf(parts)
  const before = library.view()
  const missing = [...new Set(pick(before, kind, target).picked.files.map(file => file.contentId))]
    .flatMap(id => (fknCopy(before, id) ? [] : before.contents.get(id) ?? []))
  let copied = 0
  await pool(missing, PARALLEL, async content => {
    await replicate(parts, content, FKN_BACKEND)
    onProgress?.(++copied, missing.length)
  })
  const stored: Replica[] = []
  try {
    const view = library.view()
    const { picked, name } = pick(view, kind, target)
    const pack = await storeLinkPack(parts, fkn, view, picked)
    if (pack.stored) stored.push(pack.stored.replica)
    const packRef = pack.stored && { locator: pack.stored.replica.locator, key: pack.stored.key }
    const madeAt = parts.now()
    const manifest = buildManifest(view, { kind, name, madeAt, picked, pack: packRef, thumbs: pack.thumbs })
    const sealed = await fkn.put(new Blob([encodeManifest(manifest)]))
    stored.push(sealed.replica)
    const exposed = [...new Map(picked.files.map((file, index) => [file.contentId, manifest.files[index]?.locator ?? '']))]
    const id = crypto.randomUUID()
    await library.commit([{
      e: 'share',
      id,
      g: 'info',
      v: {
        kind, target, name: manifest.name, madeAt, count: manifest.files.length,
        manifest: { locator: sealed.replica.locator, key: sealed.key }, pack: packRef, exposed,
      },
    }])
    return id
  } catch (error) {
    await Promise.all(stored.map(replica => fkn.remove(replica).catch(() => {})))
    throw error
  }
}

const isDue = (view: LibraryView, [contentId, locator]: Share['exposed'][number]) =>
  fknCopy(view, contentId)?.locator === locator && !exposure(view).has(contentId) && !leavingContents(view).has(contentId)

/**
 * Stores again under a fresh key every copy an ending link listed that is still the content's FKN copy and that no other
 * live link names, then deletes the link for good. A copy another live link names is left: ending that link handles it.
 */
export const finishEnding = async (parts: Parts, shareId: Id, onProgress?: Progress): Promise<void> => {
  const { library } = parts
  const share = library.view().shares.get(shareId)
  if (!share?.ending) return
  const todo = share.exposed.filter(pair => isDue(library.view(), pair))
  let done = 0
  await pool(todo, PARALLEL, async pair => {
    if (isDue(library.view(), pair)) await rekey(parts, pair[0])
    onProgress?.(++done, todo.length)
  })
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
    for (const share of parts.library.view().shares.values()) if (share.ending) await finishEnding(parts, share.id)
  }
  if (locks) await locks.tryRun(`drive:shares:${libraryId}`, run)
  else await run()
}
