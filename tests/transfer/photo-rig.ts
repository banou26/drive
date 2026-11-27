import type { Draft } from '../../src/domain/ops'
import type { Media } from '../../src/domain/types'
import type { VideoFrames } from '../../src/transfer/video-thumbs'
import type { storageWorld } from './storage-rig'

import { FKN_BACKEND } from '../../src/domain/types'
import { createPackWriter } from '../../src/transfer/packs'
import { frameEvery, MAX_SEEK_FRAMES } from '../../src/transfer/video-thumbs'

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

/**
 * A decoder over a video `realMs` long whose file says it lasts `fileMs`, or nothing when `null`: it goes by the duration
 * it is given, else the file's, and gives a picture every `frameEvery` of that, the one at index `i` holding 7 and `i`.
 */
export const framesOver = (realMs: number, fileMs: number | null = realMs) => {
  const asked: Parameters<VideoFrames>[1][] = []
  const frames: VideoFrames = async (_file, options) => {
    asked.push(options)
    const durationMs = options.durationMs ?? fileMs
    const every = frameEvery(durationMs)
    const count = Math.min(MAX_SEEK_FRAMES, Math.ceil(realMs / every))
    return { durationMs, every, frames: Array.from({ length: count }, (_, index) => ({ at: index * every, blob: new Blob([Uint8Array.of(7, index)]) })) }
  }
  return Object.assign(frames, { asked })
}

/** A video file `id` on content `c-<id>`, `durationMs` long when given. */
export const addVideo = (d: Device, id: string, durationMs?: number, bytes = new Uint8Array(10_000)) =>
  addPhoto(d, id, bytes, {
    mime: 'video/mp4',
    name: `${id}.mp4`,
    media: { kind: 'video', takenAt: 5, width: 64, height: 64, ...(durationMs === undefined ? {} : { durationMs }) },
  })
