import type { Album, Content, FileNode, Id, LibraryView, Media } from './types'

import { isTrashed, pathOf } from './tree'
import { isFile, PACK_MIME } from './types'

export type TimelineItem = { node: FileNode, content: Content, media: Media }

export type Day = { day: string, items: TimelineItem[] }

const MINUTE = 60_000

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

const memo = <T>(compute: (view: LibraryView) => T) => {
  const cache = new WeakMap<LibraryView, T>()
  return (view: LibraryView): T => {
    const cached = cache.get(view)
    if (cached !== undefined) return cached
    const value = compute(view)
    cache.set(view, value)
    return value
  }
}

/** A content that holds small pictures end to end. Only meaningful for a content no file references. */
export const isPack = (content: Content): boolean => content.mime === PACK_MIME

/** The packs a content's thumbs use, each once. */
export const packsOf = (content: Content): Id[] =>
  [...new Set(content.thumbs ? [content.thumbs.grid, ...content.thumbs.seek?.frames ?? []].map(slice => slice.pack) : [])]

const liveFiles = memo(view =>
  [...view.nodes.values()].filter((node): node is FileNode => isFile(node) && !isTrashed(view, node.id)))

/** Whether `id` sits inside a root folder named `Photos` (case-insensitive). */
export const inPhotosFolder = (view: LibraryView, id: Id): boolean => {
  const chain = pathOf(view, id)
  const top = chain[0]
  return chain.length >= 2 && top !== undefined && top.parentId === null && !isFile(top) && top.name.toLowerCase() === 'photos'
}

// An untrashed file stands for a photo before one in the trash, then the smaller id does, so every device picks the same.
const standsBefore = (view: LibraryView, a: Id, b: Id) => {
  const trashed = isTrashed(view, a)
  return trashed === isTrashed(view, b) ? a < b : !trashed
}

const photoFiles = memo((view): Map<string, Id> => {
  const files = new Map<string, Id>()
  for (const node of view.nodes.values()) {
    const content = isFile(node) ? view.contents.get(node.contentId) : undefined
    if (!content || !inPhotosFolder(view, node.id)) continue
    const key = `${content.size}/${node.name}`
    const other = files.get(key)
    if (other === undefined || standsBefore(view, node.id, other)) files.set(key, node.id)
  }
  return files
})

/**
 * The file of this name and size inside a root `Photos` folder, at any depth, in the trash or not. It decides alone what
 * counts as imported, so what is marked and what is skipped always agree. An untrashed match wins over one in the trash.
 */
export const photoInDrive = (view: LibraryView, name: string, size: number): Id | null =>
  photoFiles(view).get(`${size}/${name}`) ?? null

/**
 * Every untrashed file inside a root `Photos` folder whose content has media, newest first, ties by node id.
 * The same bytes kept as two files inside `Photos` are one photo: only the file with the smallest id stands for them.
 */
export const timeline = memo((view): TimelineItem[] => {
  const seen = new Set<Id>()
  return liveFiles(view)
    .filter(node => inPhotosFolder(view, node.id))
    .flatMap(node => {
      const content = view.contents.get(node.contentId)
      return content?.media ? [{ node, content, media: content.media }] : []
    })
    .sort((a, b) => b.media.takenAt - a.media.takenAt || (a.node.id < b.node.id ? -1 : 1))
    .filter(item => !seen.has(item.content.id) && seen.add(item.content.id))
})

/** The `YYYY-MM-DD` it was taken on: where it was taken when the file says, else in `deviceZone` (minutes east of UTC). */
export const dayKey = (media: Media, deviceZone: number): string => {
  const at = new Date(media.takenAt + (media.zone ?? deviceZone) * MINUTE)
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 10)
}

/** The items by day, in the order each day first appears. */
export const groupByDay = (items: readonly TimelineItem[], deviceZone: number): Day[] => {
  const days = new Map<string, TimelineItem[]>()
  for (const item of items) {
    const day = dayKey(item.media, deviceZone)
    const list = days.get(day)
    if (list) list.push(item)
    else days.set(day, [item])
  }
  return [...days].map(([day, list]) => ({ day, items: list }))
}

const sortTime = (view: LibraryView, node: FileNode) => view.contents.get(node.contentId)?.media?.takenAt ?? node.createdAt

/** The album's files that still exist untrashed, oldest first, ties by id. A file without media sorts by `createdAt`. */
export const albumItems = (view: LibraryView, albumId: Id): FileNode[] => {
  const album = view.albums.get(albumId)
  if (!album) return []
  return [...album.items.keys()]
    .flatMap(id => {
      const node = view.nodes.get(id)
      return node && isFile(node) && !isTrashed(view, id) ? [node] : []
    })
    .sort((a, b) => sortTime(view, a) - sortTime(view, b) || (a.id < b.id ? -1 : 1))
}

/** The chosen cover while it is still one of the album's items, else its first item, else `null`. */
export const albumCover = (view: LibraryView, album: Album): FileNode | null => {
  const items = albumItems(view, album.id)
  return items.find(node => node.id === album.cover) ?? items[0] ?? null
}

const matchesDate = (token: string, day: string): boolean => {
  if (/^\d{4}(-\d{2})?$/.test(token)) return day.startsWith(`${token}-`)
  if (/^\d{4}-\d{2}-\d{2}$/.test(token)) return day === token
  const month = MONTHS.findIndex(name => name === token || name.slice(0, 3) === token)
  return month >= 0 && Number(day.slice(5, 7)) === month + 1
}

/** The items every space separated token matches, by file name, camera or the day taken (year, month, day, month name). */
export const searchPhotos = (items: readonly TimelineItem[], query: string, deviceZone: number): TimelineItem[] => {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter(item => {
    const name = item.node.name.toLowerCase()
    const camera = item.media.camera?.toLowerCase() ?? ''
    const day = dayKey(item.media, deviceZone)
    return tokens.every(token => name.includes(token) || camera.includes(token) || matchesDate(token, day))
  })
}

/** The packs named by the thumbs of a content some file still references, trashed or not. */
export const packsInUse = memo((view): Set<Id> => {
  const used = new Set<Id>()
  const referenced = new Set<Id>()
  for (const node of view.nodes.values()) if (isFile(node)) referenced.add(node.contentId)
  for (const id of referenced) {
    const content = view.contents.get(id)
    for (const pack of content ? packsOf(content) : []) used.add(pack)
  }
  return used
})
