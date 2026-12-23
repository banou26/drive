import type { GooglePhoto } from '../../../app/google-photos'
import type { Session } from '../../../app/session'
import type { Id, LibraryView } from '../../../domain/types'
import type { PlatformErrorCode } from '../../../platform/port'
import type { Remote } from '../../../transfer/uploads'
import type { RowLines } from '../../storage/describe'

import { photoInDrive } from '../../../domain/photos'
import { errorCode } from '../../../platform/port'
import { describeStorage } from '../../storage/describe'
import { intoPhotos } from '../upload-path'

/** The files of the photos that are in Photos already, the photos on their way there, and those left to fetch. */
export const sortOut = (view: LibraryView, photos: readonly GooglePhoto[], coming: ReadonlySet<string>) => {
  const present: Id[] = []
  const underway: GooglePhoto[] = []
  const missing: GooglePhoto[] = []
  for (const photo of photos) {
    const file = photoInDrive(view, photo.name, photo.size)
    if (file !== null) present.push(file)
    else (coming.has(photo.key) ? underway : missing).push(photo)
  }
  return { present, underway, missing }
}

const remoteOf = ({ key, name, size, takenAt, zone, favorite }: GooglePhoto, album?: Id): Omit<Remote, 'path'> =>
  ({ origin: { source: 'google-photos', key }, name, size, modifiedAt: takenAt, zone, starred: favorite, album })

/** The oldest album of that name, so every device picks the same, or a new one once it is stored. */
const albumNamed = async ({ library, albums }: Session, name: string): Promise<Id> => {
  const [found] = [...library.view().albums.values()]
    .filter(album => album.name === name)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  return found?.id ?? albums.create(name)
}

/**
 * Queues what is missing of `photos`. With `into`, the name of a Drive album, all of them join that album: what is in
 * Photos at once, and what is on its way as it arrives.
 */
export const importPhotos = async (session: Session, photos: readonly GooglePhoto[], into?: string): Promise<void> => {
  const { library, albums, uploads } = session
  const album = into === undefined ? undefined : await albumNamed(session, into)
  const { present, underway, missing } = sortOut(library.view(), photos, uploads.importing())
  const joined = album === undefined ? null : uploads.join(new Set(underway.map(photo => photo.key)), album)
  const wanted = joined ? [...missing, ...underway.filter(photo => !joined.has(photo.key))] : missing
  await Promise.all([
    album === undefined ? null : albums.add(album, present),
    uploads.add(intoPhotos(wanted.map(photo => remoteOf(photo, album))), null),
  ])
}

export type Unready = Pick<RowLines, 'name' | 'state' | 'action'> & { id: Id }

/**
 * What keeps the default storage from taking a file now, in the words of the Storage screen, `null` when nothing does.
 * It is tried for real, as its status says ready without asking it: by the Storage screen's own test, and a service by
 * removing a file nobody has, which goes through this tab's session there and so corrects that status.
 */
export const unready = async ({ library, storage, backends }: Session): Promise<Unready | null> => {
  const view = library.view()
  const entry = view.backends.get(view.storage.primary)
  if (!entry) return null
  let error: PlatformErrorCode | null = null
  if (entry.kind !== 'site') {
    const result = await storage.test(entry)
    if (!result.ok) error = result.reason === 'denied' || result.reason === 'read-only' ? 'denied' : 'unavailable'
  } else if (await storage.status(entry.id) === 'ready') {
    const nothing = { backendId: entry.id, locator: `.drive-probe-${crypto.randomUUID()}`, encrypted: entry.encrypted, storedSize: 0 }
    await backends().get(entry.id)?.remove(nothing).catch((failure: unknown) => {
      error = errorCode(failure) === 'denied' ? 'denied' : 'unavailable'
    })
  }
  const status = await storage.status(entry.id)
  if (status === 'ready' && error === null) return null
  const { name, state, action } = describeStorage(entry, view.storage, { wanted: 0, present: 0, misplaced: 0, error }, status)
  return { id: entry.id, name, state, action }
}
