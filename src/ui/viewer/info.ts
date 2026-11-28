import type { Content, FileNode, LibraryView, Media } from '../../domain/types'

import { contentProviders } from '../../domain/providers'
import { parentOf } from '../../domain/tree'
import { formatSize } from '../shared/format'

export type InfoLink = { text: string, href: string }

export type InfoRow =
  | { key: 'date' | 'name' | 'size' | 'camera' | 'place' | 'providers', text: string }
  | { key: 'folder' | 'albums', links: InfoLink[] }

/** `timeZone` is where a date the file did not place is shown, this device's by default. */
export type InfoOptions = { locale?: string, timeZone?: string }

const MINUTE = 60_000

const WHEN = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const

const when = (at: number, { locale, timeZone }: InfoOptions) => new Intl.DateTimeFormat(locale, { ...WHEN, timeZone }).format(at)

/** What is known of a file of its own: a library file, or one a link lists. */
export type InfoFacts = { name: string, size?: number, modifiedAt: number, media?: Media }

/** The rows any file has, in order, leaving out what there is nothing to say about. */
export const factRows = ({ name, size, modifiedAt, media }: InfoFacts, options: InfoOptions = {}): InfoRow[] => {
  const date = !media
    ? when(modifiedAt, options)
    : media.zone === undefined ? when(media.takenAt, options) : when(media.takenAt + media.zone * MINUTE, { ...options, timeZone: 'UTC' })
  const sized = media && media.width > 0 && media.height > 0 ? ` · ${media.width} × ${media.height}` : ''
  return [
    { key: 'date', text: date },
    { key: 'name', text: name },
    ...(size === undefined ? [] : [{ key: 'size', text: `${formatSize(size)}${sized}` } as const]),
    ...(media?.camera ? [{ key: 'camera', text: media.camera } as const] : []),
    ...(media?.place ? [{ key: 'place', text: media.place.map(value => value.toFixed(4)).join(', ') } as const] : []),
  ]
}

/** What the info panel lists for a file of the library: its own rows, then where it is kept. */
export const infoRows = (node: FileNode, content: Content | undefined, view: LibraryView, options: InfoOptions = {}): InfoRow[] => {
  const folder = parentOf(view, node.id)
  const albums = [...view.albums.values()]
    .filter(album => album.items.has(node.id))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
    .map(album => ({ text: album.name, href: `/albums/${album.id}` }))
  const providers = contentProviders(view, content)
  return [
    ...factRows({ name: node.name, size: content?.size, modifiedAt: node.modifiedAt, media: content?.media }, options),
    ...(providers.length > 0 ? [{ key: 'providers' as const, text: `Stored in ${providers.map(p => `${p.name} (${p.tag})`).join(', ')}` }] : []),
    { key: 'folder', links: [{ text: 'Show in folder', href: folder === null ? '/files' : `/files/${folder}` }] },
    ...(albums.length > 0 ? [{ key: 'albums', links: albums } as const] : []),
  ]
}
