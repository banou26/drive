import type { Item, Refusal } from '../../app/attaching'
import type { Id, LibraryView, PackSlice } from '../../domain/types'
import type { FileKind } from '../files/kinds'
import type { Row } from '../files/listing'

import { linkOf } from '../../app/attaching'
import { albumCover, albumItems } from '../../domain/photos'
import { includesPlaces } from '../../domain/share-manifest'
import { isFile } from '../../domain/types'
import { kindFor } from '../files/kinds'
import { folderRows, isLiveFolder, locationOf, recentRows, searchRows } from '../files/listing'
import { formatDate, formatSize, itemsText, linkSummary, PLACES_INCLUDED } from '../shared/format'

/** What the picker lists: a tab, or a folder, `null` for the one that holds all others. */
export type Place = 'recent' | 'albums' | { folder: Id | null }

/**
 * Something the picker lists. `detail` is what it is like, asked only for the rows on screen: a search can find thousands,
 * and formatting their dates took most of its time. `open` is the folder to go to, for a folder.
 */
export type Entry = { item: Item, name: string, kind: FileKind | 'album', detail: () => string, slice?: PackSlice, open?: Id }

const BY_NAME = { key: 'name', dir: 'asc' } as const
const NEWEST = { key: 'date', dir: 'desc' } as const

/** With `isMixed` each says which folder it is in, since two of one name can stand there. */
const entryOf = (view: LibraryView, now: number, isMixed: boolean) => (row: Row): Entry => {
  const { node } = row
  const file = isFile(node)
  return {
    item: { kind: file ? 'file' : 'folder', target: node.id },
    name: node.name,
    kind: kindFor(row),
    detail: () => [...(isMixed ? [locationOf(view, node.id)] : []), ...(file ? [formatSize(row.size ?? 0), formatDate(row.date, now)] : ['Folder'])].join(' · '),
    slice: file ? view.contents.get(node.contentId)?.thumbs?.grid : undefined,
    open: file ? undefined : node.id,
  }
}

const albumEntries = (view: LibraryView): Entry[] =>
  [...view.albums.values()].sort((a, b) => b.createdAt - a.createdAt).map(album => {
    const cover = albumCover(view, album)
    return {
      item: { kind: 'album', target: album.id },
      name: album.name,
      kind: 'album',
      detail: () => itemsText(albumItems(view, album.id).length),
      slice: cover ? view.contents.get(cover.contentId)?.thumbs?.grid : undefined,
    }
  })

/** What is at a place, or everything whose name holds `query`. */
export const entriesOf = (view: LibraryView, place: Place, query: string, now: number): Entry[] => {
  const wanted = query.trim().toLowerCase()
  if (wanted) return [...albumEntries(view).filter(({ name }) => name.toLowerCase().includes(wanted)), ...searchRows(view, query, BY_NAME).map(entryOf(view, now, true))]
  if (place === 'albums') return albumEntries(view)
  const rows = place === 'recent' ? recentRows(view, NEWEST) : folderRows(view, place.folder !== null && isLiveFolder(view, place.folder) ? place.folder : null, BY_NAME)
  return rows.map(entryOf(view, now, place === 'recent'))
}

const REFUSED: Record<Refusal, string> = {
  empty: 'Empty',
  'too-many': 'Too many files for one link',
  elsewhere: 'Not on FKN Storage',
}

/**
 * What stands under a name, the end of which a narrow window cuts off. Of a folder or an album with a link that is what
 * the link opens, which can be older.
 */
export const factsOf = (view: LibraryView, { item, name, detail }: Entry, refusal: Refusal | null): string[] => {
  if (refusal) return [REFUSED[refusal]]
  const link = linkOf(view, item)
  if (!link) return [detail()]
  const shared = link.name === name ? 'Shared' : `Shared as ${link.name}`
  return [shared, ...(includesPlaces(view, link) ? [PLACES_INCLUDED] : []), 'count' in link ? linkSummary(link.count, link.madeAt) : detail()]
}
