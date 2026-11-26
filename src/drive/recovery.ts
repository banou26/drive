import { getFileReplicas } from './index-codec'
import { FKN_BACKEND_ID, type DriveIndex, type StoredObjectInfo } from './types'

/** Minimum age (24 h) before an unreferenced ready object is flagged, avoiding active uploads on other devices. */
export const ORPHAN_MIN_AGE_MS = 86_400_000

export const findOrphans = (
  listed: readonly StoredObjectInfo[],
  index: DriveIndex,
  now = Date.now(),
): StoredObjectInfo[] => {
  const referenced = new Set<string>()
  for (const entry of Object.values(index.entries)) {
    if (entry.kind !== 'file') continue
    for (const replica of getFileReplicas(entry)) {
      if (replica.backendId === FKN_BACKEND_ID && replica.locator) referenced.add(replica.locator)
    }
    if (entry.thumb) referenced.add(entry.thumb.url)
  }

  return listed.filter((obj) =>
    obj.status === 'ready'
    && !referenced.has(obj.url)
    && now - obj.created >= ORPHAN_MIN_AGE_MS,
  )
}
