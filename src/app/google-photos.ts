import type { PhotoAlbum, PhotoItem, SiteCode } from '../backends/site/protocol'
import type { Seen, SiteStatus } from '../backends/site/session'
import type { Platform, SignInOutcome } from '../platform/port'

import { GOOGLE_PHOTOS } from '../backends/site/google-photos'
import { siteError } from '../backends/site/protocol'
import { createSiteSession } from '../backends/site/session'
import { safeName } from '../domain/name'
import { isHeif, isVideoContainer, SNIFF_BYTES, sniffInline } from '../domain/sniff'

/** A picture or video of the person's Google Photos, with its file's size and a name Drive accepts for it. */
export type GooglePhoto = PhotoItem & { name: string, size: number }

/**
 * The person's Google Photos, to import from. Every rejection is an Error whose `code` is `signed-out` when Google has
 * no session here, `busy` when it is about the service and not what was asked for, or else says what it was. A call
 * whose signal is aborted rejects with the signal's reason.
 * What `page` and `albums` answered is remembered until the next sign-in.
 */
export type GooglePhotos = {
  status: () => SiteStatus
  subscribe: (listener: () => void) => () => void
  /** Opens Google's sign-in window, so it must be called first thing in a click handler. */
  signIn: () => Promise<SignInOutcome>
  /**
   * Signs FKN's jar out of Google, and so Google Drive storage and other FKN apps too, so any account can sign in next.
   * Rejects as the platform does when the jar did not take it.
   */
  useAnother: () => Promise<void>
  /** A page of the library, or of `album`, and the cursor of the next one. A page before the last may be empty. */
  page: (cursor: string | null, album?: string) => Promise<{ photos: GooglePhoto[], next: string | null }>
  /** Every album. `name` is that of the Drive album it is imported into. */
  albums: () => Promise<Array<PhotoAlbum & { name: string }>>
  /** The small picture an item or an album names as its `picture`. */
  picture: (address: string, signal: AbortSignal) => Promise<Uint8Array>
  /** An item's whole file, its type told from its bytes. */
  file: (key: string, signal: AbortSignal, onProgress: (loaded: number) => void) => Promise<Blob>
  close: () => void
}

const PICTURE_SIZE = 512
const PICTURES_AT_ONCE = 6
const PICTURES_KEPT = 300
const FOLD = 8 * 1_048_576

/** A name for an item Google gives none for, the same on every visit, as an imported photo is known by its name and size. */
const nameFor = ({ takenAt, zone, durationMs }: PhotoItem) => {
  const taken = new Date(takenAt + zone * 60_000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '.')
  return durationMs === undefined ? `Photo ${taken}.jpg` : `Video ${taken}.mp4`
}

const typeOf = (head: Uint8Array) =>
  sniffInline(head) ?? (isHeif(head) ? 'image/heic' : isVideoContainer(head) ? 'video/mp4' : '')

/**
 * The name of the Drive album each album goes into, by its key. Albums that share a name are told apart by a number, in
 * the order of their keys and not of the listing, so a later visit gives the same names.
 */
export const albumNames = (albums: readonly PhotoAlbum[]): Map<string, string> => {
  const own = new Map([...albums].sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ key, title }) => [key, title.trim() === '' ? 'Untitled' : safeName(title)]))
  const taken = new Set(own.values())
  const given = new Set<string>()
  return new Map([...own].map(([key, title]) => {
    let name = title
    // Cut so that the number still fits in the longest name Drive accepts.
    for (let count = 2; given.has(title) && taken.has(name); count++) name = `${title.slice(0, 250)} ${count}`
    given.add(title)
    taken.add(name)
    return [key, name]
  }))
}

/**
 * `seen` is what this device keeps of the sign-in there. Until the first one, no page is attached and nothing is asked.
 * `id` is the library's: the browser holds one Google sign-in for everyone who uses Drive in it, so one made for another
 * library is never shown to this one, and is signed out when a person here signs in.
 */
export const createGooglePhotos = (options: {
  frames: Platform['frames']
  mount: () => HTMLIFrameElement
  seen?: Seen
  id?: string
}): GooglePhotos => {
  const session = createSiteSession({ ...options, provider: GOOGLE_PHOTOS, config: { jar: 'persistent', folder: '', id: options.id }, anyAccount: true })
  const answers = new Map<string, unknown>()
  const pictures = new Map<string, Uint8Array>()
  const waiting: Array<() => void> = []
  let asking = 0

  // Loads the frame code, so the first press on a sign-in button already opens its window.
  options.frames.warm()

  const forget = () => {
    answers.clear()
    pictures.clear()
  }

  // Before anyone else hears of a sign-in: it may be to another account.
  session.subscribe(() => {
    if (session.status() === 'ready') forget()
  })

  const guard = <T>(promise: Promise<T>): Promise<T> =>
    promise.catch((error: unknown) => {
      if ((error as { name?: unknown } | null)?.name === 'AbortError') throw error
      const code = (error as { code?: unknown } | null)?.code
      const known = typeof code === 'string' ? code as SiteCode : 'unavailable'
      throw siteError(session.status() === 'signed-out' ? 'signed-out' : known, error instanceof Error ? error.message : String(error))
    })

  const remembered = async <T>(name: string, ask: () => Promise<T>): Promise<T> => {
    if (!answers.has(name)) answers.set(name, await ask())
    return answers.get(name) as T
  }

  const page = async (cursor: string | null, album?: string) => {
    const { items, next } = await (album === undefined ? session.call('timeline', [cursor]) : session.call('album', [album, cursor]))
    const details = items.length > 0 ? await session.call('details', [items.map(item => item.key)]) : []
    const known = new Map(details.map(each => [each.key, each]))
    const photos = items.map((item): GooglePhoto => {
      const { name = '', size = 0 } = known.get(item.key) ?? {}
      return { ...item, name: name.trim() === '' ? nameFor(item) : safeName(name), size }
    })
    return { photos, next }
  }

  const albums = async () => {
    const found = new Map<string, PhotoAlbum>()
    let cursor: string | null = null
    do {
      const answer: { albums: PhotoAlbum[], next: string | null } = await session.call('albums', [cursor])
      for (const album of answer.albums) found.set(album.key, album)
      cursor = answer.next
    } while (cursor !== null)
    const names = albumNames([...found.values()])
    return [...found.values()].map(album => ({ ...album, name: names.get(album.key) as string }))
  }

  const picture = async (address: string, signal: AbortSignal) => {
    const kept = pictures.get(address)
    if (kept) return kept
    if (asking < PICTURES_AT_ONCE) asking++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      signal.throwIfAborted()
      const bytes = await session.call('picture', [address, PICTURE_SIZE, PICTURE_SIZE])
      pictures.set(address, bytes)
      const [oldest = ''] = pictures.keys()
      if (pictures.size > PICTURES_KEPT) pictures.delete(oldest)
      return bytes
    } finally {
      const next = waiting.shift()
      if (next) next()
      else asking--
    }
  }

  // What arrived is folded into Blobs the browser may keep out of memory, so a long video does not fill the page's.
  const file = async (key: string, signal: AbortSignal, onProgress: (loaded: number) => void) => {
    const reader = session.read(key, 0, Infinity, signal).getReader()
    const folded: Blob[] = []
    let parts: Uint8Array<ArrayBuffer>[] = []
    let loaded = 0
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      parts.push(next.value as Uint8Array<ArrayBuffer>)
      loaded += next.value.byteLength
      if (loaded >= (folded.length + 1) * FOLD) {
        folded.push(new Blob(parts))
        parts = []
      }
      onProgress(loaded)
    }
    const whole = new Blob([...folded, ...parts])
    return whole.slice(0, whole.size, typeOf(new Uint8Array(await whole.slice(0, SNIFF_BYTES).arrayBuffer())))
  }

  return {
    status: session.status,
    subscribe: session.subscribe,
    // Here too, as a status that read ready all along tells no listener.
    signIn: () => session.signIn().then(outcome => {
      if (outcome === 'authed') forget()
      return outcome
    }),
    useAnother: () => session.signOut().then(forget),
    page: (cursor, album) => guard(remembered(JSON.stringify([cursor, album]), () => page(cursor, album))),
    albums: () => guard(remembered('albums', albums)),
    picture: (address, signal) => guard(picture(address, signal)),
    file: (key, signal, onProgress) => guard(file(key, signal, onProgress)),
    close: session.close,
  }
}
