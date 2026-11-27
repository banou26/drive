import type { ByteSource } from '../../backends/port'
import type { ShareLink } from '../../domain/share-codec'
import type { ShareFile, ShareManifest } from '../../domain/types'
import type { Platform } from '../../platform/port'

import { decodeManifest } from '../../domain/share-manifest'
import { platformError } from '../../platform/port'

export type Objects = Platform['objects']

/** The most a link's own objects (its manifest and its pack of pictures) are read up to. */
export const MAX_SEALED = 64 * 1024 * 1024

/** The whole of one small sealed object, refused unread when it is larger than `MAX_SEALED`. */
export const readSealed = async (objects: Objects, ref: { locator: string, key: string }): Promise<Uint8Array> => {
  const blob = await objects.get(ref.locator, ref.key)
  if (blob.size > MAX_SEALED) throw platformError('invalid', 'This link is not valid.')
  return new Uint8Array(await blob.arrayBuffer())
}

/** The manifest a folder or album link opens. Rejects as `invalid` when it is not one, or not of the link's kind. */
export const loadManifest = async (objects: Objects, link: ShareLink): Promise<ShareManifest> => {
  const manifest = decodeManifest(await readSealed(objects, link))
  if (!manifest || manifest.kind !== link.kind) throw platformError('invalid', 'This link is not valid.')
  return manifest
}

/** Ranged reads of one file a link lists. */
export const openFile = async (objects: Objects, file: ShareFile): Promise<ByteSource> => {
  const blob = await objects.get(file.locator, file.key)
  return { size: blob.size, read: (start, end) => blob.slice(start, end).stream() }
}
