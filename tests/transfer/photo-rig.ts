import type { Draft } from '../../src/domain/ops'
import type { Media } from '../../src/domain/types'
import type { storageWorld } from './storage-rig'

import { FKN_BACKEND } from '../../src/domain/types'
import { createPackWriter } from '../../src/transfer/packs'

export type Device = Awaited<ReturnType<ReturnType<typeof storageWorld>['device']>>

/** Stores `bytes` on FKN and commits a file `id` on content `c-<id>`, with its media when given. */
export const addPhoto = async (d: Device, id: string, bytes: Uint8Array<ArrayBuffer>, options: { mime?: string, media?: Media, name?: string } = {}) => {
  const contentId = `c-${id}`
  const { replica: { backendId, ...replica }, key } = await d.backends().get(FKN_BACKEND)!.put(new Blob([bytes]))
  const drafts: Draft[] = [
    { e: 'content', id: contentId, g: 'blob', v: { size: bytes.length, mime: options.mime ?? 'image/png', key } },
    { e: 'content', id: contentId, g: 'replica', k: backendId, v: replica },
    ...(options.media ? [{ e: 'content', id: contentId, g: 'media', v: options.media } as Draft] : []),
    { e: 'file', id, g: 'born', v: 1 },
    { e: 'file', id, g: 'name', v: options.name ?? `${id}.png` },
    { e: 'file', id, g: 'parent', v: null },
    { e: 'file', id, g: 'body', v: { contentId, modifiedAt: 1_600_000_000_000 } },
  ]
  await d.library.commit(drafts)
  return contentId
}

/** A pack writer whose idle timer never fires: the test flushes it. */
export const manualPacks = (d: Device) => {
  let ids = 0
  return createPackWriter({ parts: d.parts, schedule: () => () => {}, newId: () => `pack${++ids}` })
}
