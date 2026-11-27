import type { ShareManifest } from '../../domain/types'
import type { Sort } from '../files/listing'

import { dayKey } from '../../domain/photos'

/** One line of a folder link's list: a folder or a file, each by its index in the manifest. */
export type Entry = { folder: number, name: string } | { file: number, name: string, modifiedAt: number, size: number }

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const keyOf = (sort: Sort, a: Entry, b: Entry) => {
  if (sort.key === 'name' || !('file' in a) || !('file' in b)) return collator.compare(a.name, b.name)
  return sort.key === 'date' ? a.modifiedAt - b.modifiedAt : a.size - b.size
}

const at = (entry: Entry) => ('file' in entry ? entry.file : entry.folder)

/** The folders and then the files inside folder `folder`, each group in the sort asked, ties by name then index. */
export const entriesOf = (manifest: ShareManifest, folder: number, sort: Sort): Entry[] => {
  const dir = sort.dir === 'asc' ? 1 : -1
  const compare = (a: Entry, b: Entry) => keyOf(sort, a, b) * dir || collator.compare(a.name, b.name) || at(a) - at(b)
  const folders: Entry[] = manifest.folders.flatMap((each, index) => (index > 0 && each.parent === folder ? [{ folder: index, name: each.name }] : []))
  const files: Entry[] = manifest.files.flatMap((each, index) =>
    each.folder === folder ? [{ file: index, name: each.name, modifiedAt: each.modifiedAt, size: each.size }] : [])
  return [...folders.sort(compare), ...files.sort(compare)]
}

/** The folders from the shared one down to `folder`, by index. */
export const trailOf = (manifest: ShareManifest, folder: number): number[] => {
  const trail: number[] = []
  for (let at = folder; at >= 0 && trail.length <= manifest.folders.length; at = manifest.folders[at]?.parent ?? -1) trail.unshift(at)
  return trail
}

/** An album link's files by the day each was taken, in the manifest's order. A file with no media goes by its modified time. */
export const albumDays = (manifest: ShareManifest, zone: number): { day: string, files: number[] }[] => {
  const days = new Map<string, number[]>()
  for (const [index, file] of manifest.files.entries()) {
    const day = dayKey(file.media ?? { kind: 'image', takenAt: file.modifiedAt, width: 0, height: 0 }, zone)
    const list = days.get(day)
    if (list) list.push(index)
    else days.set(day, [index])
  }
  return [...days].map(([day, files]) => ({ day, files }))
}
