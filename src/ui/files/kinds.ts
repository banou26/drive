import type { Row } from './listing'

import { isFile } from '../../domain/types'

/** Visual categories for browsing only. Opening a file still checks its bytes. */
export const KINDS = {
  folder: 'Folders',
  document: 'Documents',
  sheet: 'Spreadsheets',
  slides: 'Presentations',
  pdf: 'PDFs',
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  archive: 'Archives',
  code: 'Code',
  other: 'Other files',
}

export type FileKind = keyof typeof KINDS

const extensions: Partial<Record<FileKind, string>> = {
  document: 'doc docx docm odt pages rtf md markdown txt log epub',
  sheet: 'xls xlsx xlsm ods numbers tsv csv',
  slides: 'ppt pptx pptm odp key',
  pdf: 'pdf',
  image: 'jpg jpeg png gif bmp webp avif heic heif jxl tif tiff svg dng raw arw cr2 cr3 nef orf raf rw2 ico',
  video: 'mp4 mov mkv m4v webm avi mpg mpeg m2ts wmv flv 3gp',
  audio: 'mp3 m4a ogg wav flac aac aiff wma opus m3u m3u8',
  archive: 'zip rar 7z tar tgz gz bz2 xz zst',
  code: 'js mjs cjs ts jsx tsx json yml yaml html htm css xml toml py rs go sh java rb c cpp h',
}

const byExtension = new Map<string, FileKind>()
for (const kind of Object.keys(extensions) as FileKind[]) {
  for (const ext of extensions[kind]?.split(' ') ?? []) byExtension.set(ext, kind)
}

export const kindFor = (row: Pick<Row, 'node' | 'media'>): FileKind => {
  if (!isFile(row.node)) return 'folder'
  if (row.media) return row.media
  const name = row.node.name
  const dot = name.lastIndexOf('.')
  return dot > 0 ? byExtension.get(name.slice(dot + 1).toLowerCase()) ?? 'other' : 'other'
}

export const DATES = {
  today: 'Today',
  week: 'Last 7 days',
  month: 'Last 30 days',
  year: 'This year',
}

export type FileFilters = { type?: FileKind, modified?: keyof typeof DATES }

/** Unknown parameters from an old bookmark mean no restriction. */
export const filtersOf = (params: URLSearchParams): FileFilters => {
  const type = params.get('type')
  const modified = params.get('modified')
  return {
    type: type && Object.hasOwn(KINDS, type) ? type as FileKind : undefined,
    modified: modified && Object.hasOwn(DATES, modified) ? modified as keyof typeof DATES : undefined,
  }
}

/** Use calendar days, including today, even across daylight saving changes. */
export const filterRows = (rows: readonly Row[], { type, modified }: FileFilters, now = Date.now()): readonly Row[] => {
  if (!type && !modified) return rows
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  if (modified === 'year') start.setMonth(0, 1)
  if (modified === 'month' || modified === 'week') start.setDate(start.getDate() - (modified === 'month' ? 29 : 6))
  const since = start.getTime()
  return rows.filter(row => (!type || kindFor(row) === type) && (!modified || (row.date >= since && row.date <= now)))
}
