import type { Content, FileNode, LibraryView } from '../../domain/types'

import { parentOf } from '../../domain/tree'
import { formatSize } from '../shared/format'

export type InfoLink = { text: string, href: string }

export type InfoRow = { key: 'date' | 'name' | 'size' | 'camera' | 'place', text: string } | { key: 'folder' | 'albums', links: InfoLink[] }

/** `timeZone` is where a date the file did not place is shown, this device's by default. */
export type InfoOptions = { locale?: string, timeZone?: string }

const MINUTE = 60_000

const WHEN = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const

const when = (at: number, { locale, timeZone }: InfoOptions) => new Intl.DateTimeFormat(locale, { ...WHEN, timeZone }).format(at)

/** What the info panel lists for a file, in order, leaving out what there is nothing to say about. */
export const infoRows = (node: FileNode, content: Content | undefined, view: LibraryView, options: InfoOptions = {}): InfoRow[] => {
  const media = content?.media
  const date = !media
    ? when(node.modifiedAt, options)
    : media.zone === undefined ? when(media.takenAt, options) : when(media.takenAt + media.zone * MINUTE, { ...options, timeZone: 'UTC' })
  const sized = media && media.width > 0 && media.height > 0 ? ` · ${media.width} × ${media.height}` : ''
  const folder = parentOf(view, node.id)
  const albums = [...view.albums.values()]
    .filter(album => album.items.has(node.id))
    .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
    .map(album => ({ text: album.name, href: `/albums/${album.id}` }))
  const rows: InfoRow[] = [
    { key: 'date', text: date },
    { key: 'name', text: node.name },
    ...(content ? [{ key: 'size', text: `${formatSize(content.size)}${sized}` } as const] : []),
    ...(media?.camera ? [{ key: 'camera', text: media.camera } as const] : []),
    ...(media?.place ? [{ key: 'place', text: media.place.map(value => value.toFixed(4)).join(', ') } as const] : []),
    { key: 'folder', links: [{ text: 'Show in folder', href: folder === null ? '/files' : `/files/${folder}` }] },
    ...(albums.length > 0 ? [{ key: 'albums', links: albums } as const] : []),
  ]
  return rows
}
