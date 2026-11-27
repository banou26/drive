import type { ShareManifest } from '../../domain/types'

/** Where a visitor is in a link: the open folder (0, the shared folder, and always 0 in an album), and the open file. */
export type Place = { folder: number, item: number | null }

/** What a share page keeps in `history.state`, never in its address, so the host never learns where a visitor went. */
export type PlaceState = { in: number, item: number | null }

export const ROOT: Place = { folder: 0, item: null }

const isIndex = (value: unknown, count: number): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < count

/** The place `state` names, or the root unless it is exactly `{ in, item }` with both in range. */
export const placeOf = (state: unknown, manifest: ShareManifest): Place => {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return ROOT
  const keys = Object.keys(state)
  if (keys.length !== 2 || !keys.includes('in') || !keys.includes('item')) return ROOT
  const { in: folder, item } = state as Record<string, unknown>
  if (!isIndex(folder, manifest.kind === 'folder' ? manifest.folders.length : 1)) return ROOT
  if (item === null) return { folder, item }
  if (!isIndex(item, manifest.files.length)) return ROOT
  return manifest.kind === 'album' || manifest.files[item]?.folder === folder ? { folder, item } : ROOT
}

export const stateOf = (place: Place): PlaceState => ({ in: place.folder, item: place.item })
