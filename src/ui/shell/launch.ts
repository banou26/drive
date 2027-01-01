import type { Id } from '../../domain/types'
import type { Platform } from '../../platform/port'
import type { Site } from '../../site'
import type { Picked } from '../../transfer/uploads'

import { mediaKindOf } from '../../domain/media-kind'
import { walkAllSettled } from '../files/pick'
import { inPhotos } from '../photos/in-photos'
import { intoPhotos } from '../photos/upload-path'

export { attachLaunchQueue } from './launch-queue'

const askedBackground = new WeakSet<Platform['background']>()

/** Asks at most once per session for background uploads after a non-empty share arrives. */
export const askBackgroundForLaunch = async (
  background: Platform['background'],
  needsTab: boolean,
  reason: string,
): Promise<void> => {
  if (needsTab || askedBackground.has(background) || !background.supported()) return
  askedBackground.add(background)
  if (await background.running().catch(() => true)) return
  await background.start(reason).catch(() => {})
}

export type LaunchTarget = {
  site: Site
  location: string
  search?: string
  folderId: Id | null
  navigate: (to: string) => void
  add: (picked: readonly Picked[], parentId: Id | null) => Promise<void>
}

export type LaunchResult = {
  added: number
  failed: number
}

/**
 * Walks launched handles, navigates to the destination (closing any open viewer), and uploads each readable file.
 * On Photos, only images and videos enter the `Photos` folder; other files go to Drive root.
 */
export const receiveLaunchedFiles = async (files: readonly FileSystemHandle[], target: LaunchTarget): Promise<LaunchResult> => {
  if (files.length === 0) return { added: 0, failed: 0 }
  const { picked, failed } = await walkAllSettled(files)
  if (picked.length === 0) return { added: 0, failed }

  const wantsPhotos = target.site === 'photos' || inPhotos(target.location)
  let destination: string
  let batch: Picked[]
  let parentId: Id | null

  if (wantsPhotos) {
    const media: Picked[] = []
    const other: Picked[] = []
    for (const item of picked) {
      if (mediaKindOf(item.file.name, item.file.type) !== null) media.push(item)
      else other.push(item)
    }
    destination = media.length > 0 ? '/photos' : '/files'
    batch = [...intoPhotos(media), ...other]
    parentId = null
  } else {
    destination = target.folderId ? `/files/${target.folderId}` : '/files'
    batch = picked
    parentId = target.folderId
  }

  if (target.location !== destination || (target.search ?? '') !== '') target.navigate(destination)
  await target.add(batch, parentId)
  return { added: batch.length, failed }
}
