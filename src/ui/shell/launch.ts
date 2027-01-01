import type { Id } from '../../domain/types'
import type { Site } from '../../site'
import type { Picked } from '../../transfer/uploads'

import { walkAll } from '../files/pick'
import { inPhotos } from '../photos/in-photos'
import { intoPhotos } from '../photos/upload-path'

type Receive = (files: readonly FileSystemHandle[]) => void

type Slot = {
  receive: Receive | null
  pending: FileSystemHandle[][]
}

const slots = new WeakMap<LaunchQueue, Slot>()

/**
 * Registers the app's single `launchQueue` consumer once the library can accept files.
 * Detaching keeps any files delivered before the next ready session attaches again.
 */
export const attachLaunchQueue = (queue: LaunchQueue, receive: Receive): (() => void) => {
  const existing = slots.get(queue)
  if (existing) {
    existing.receive = receive
    for (const batch of existing.pending.splice(0)) receive(batch)
    return () => {
      if (existing.receive === receive) existing.receive = null
    }
  }
  const slot: Slot = { receive, pending: [] }
  slots.set(queue, slot)
  try {
    queue.setConsumer(params => {
      const files = params?.files
      if (!files || files.length === 0) return
      if (slot.receive) slot.receive(files)
      else slot.pending.push([...files])
    })
  } catch {
    slots.delete(queue)
    return () => {}
  }
  return () => {
    if (slot.receive === receive) slot.receive = null
  }
}

export type LaunchTarget = {
  site: Site
  location: string
  folderId: Id | null
  add: (picked: readonly Picked[], parentId: Id | null) => Promise<void>
}

/** Walks launched file handles and uploads them flat into Photos on Photos or into the current Drive destination. */
export const receiveLaunchedFiles = async (files: readonly FileSystemHandle[], target: LaunchTarget): Promise<boolean> => {
  if (files.length === 0) return false
  const picked = await walkAll(files)
  if (picked.length === 0) return false
  const photos = target.site === 'photos' || inPhotos(target.location)
  await target.add(photos ? intoPhotos(picked) : picked, photos ? null : target.folderId)
  return true
}
