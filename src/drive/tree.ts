import { getFileReplicas } from './index-codec'
import { FKN_BACKEND_ID, type DriveEntry, type DriveFolderEntry, type DriveIndex, type DriveView, type SortDir, type SortKey } from './types'

export type VisibleItem = {
  entry: DriveEntry
  locationLabel?: string
}

const NAME_COLLATOR = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  toml: 'text/plain',
  xml: 'text/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  jsx: 'text/javascript',
  py: 'text/x-python',
  rs: 'text/x-rust',
  go: 'text/x-go',
  sh: 'text/x-shellscript',
  log: 'text/plain',
  pdf: 'application/pdf',
  zip: 'application/zip',
}

export const guessMimeFromName = (name: string, providedType = ''): string => {
  const clean = providedType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (clean && clean !== 'application/octet-stream') return clean
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return clean || 'application/octet-stream'
  const ext = name.slice(dot + 1).toLowerCase()
  return EXT_MIME[ext] ?? (clean || 'application/octet-stream')
}

export const isEffectivelyTrashed = (entries: Record<string, DriveEntry>, entry: DriveEntry): boolean => {
  const seen = new Set<string>()
  let cursor: DriveEntry | undefined = entry
  while (cursor) {
    if (cursor.trashedAt !== undefined) return true
    if (seen.has(cursor.id)) return false
    seen.add(cursor.id)
    if (cursor.parentId === null) return false
    cursor = entries[cursor.parentId]
  }
  return false
}

export const getBreadcrumbs = (entries: Record<string, DriveEntry>, folderId: string | null): DriveFolderEntry[] => {
  const chain: DriveFolderEntry[] = []
  const seen = new Set<string>()
  let currentId = folderId
  while (currentId !== null) {
    if (seen.has(currentId)) break
    seen.add(currentId)
    const item = entries[currentId]
    if (!item || item.kind !== 'folder') break
    chain.push(item)
    currentId = item.parentId
  }
  chain.reverse()
  return chain
}

export const getLocationLabel = (entries: Record<string, DriveEntry>, parentId: string | null): string => {
  const crumbs = getBreadcrumbs(entries, parentId)
  if (crumbs.length === 0) return 'My Drive'
  return `My Drive / ${crumbs.map((c) => c.name).join(' / ')}`
}

export const resolveRestoreParent = (entries: Record<string, DriveEntry>, entry: DriveEntry): string | null => {
  if (entry.parentId === null) return null
  const parent = entries[entry.parentId]
  if (!parent || parent.kind !== 'folder') return null
  if (isEffectivelyTrashed(entries, parent)) return null
  return parent.id
}

export const canMove = (
  entries: Record<string, DriveEntry>,
  entryIds: readonly string[],
  targetFolderId: string | null,
): boolean => {
  if (entryIds.length === 0) return false
  if (targetFolderId !== null) {
    const target = entries[targetFolderId]
    if (!target || target.kind !== 'folder' || isEffectivelyTrashed(entries, target)) return false
  }

  const movingSet = new Set(entryIds)
  for (const id of entryIds) {
    if (!entries[id]) return false
    if (targetFolderId === id) return false
  }

  // Walk up from targetFolderId to ensure it is not inside any moved folder.
  const seen = new Set<string>()
  let cursor = targetFolderId
  while (cursor !== null) {
    if (movingSet.has(cursor)) return false
    if (seen.has(cursor)) return false
    seen.add(cursor)
    const node = entries[cursor]
    cursor = node ? node.parentId : null
  }
  return true
}

export const collectSubtree = (entries: Record<string, DriveEntry>, rootIds: readonly string[]): DriveEntry[] => {
  const childrenByParent = new Map<string | null, DriveEntry[]>()
  for (const entry of Object.values(entries)) {
    const bucket = childrenByParent.get(entry.parentId) ?? []
    bucket.push(entry)
    childrenByParent.set(entry.parentId, bucket)
  }

  const collected: DriveEntry[] = []
  const visited = new Set<string>()
  const queue = [...rootIds]
  while (queue.length > 0) {
    const id = queue.shift()
    if (id === undefined || visited.has(id)) continue
    const entry = entries[id]
    if (!entry) continue
    visited.add(id)
    collected.push(entry)
    if (entry.kind === 'folder') {
      for (const child of childrenByParent.get(entry.id) ?? []) {
        if (!visited.has(child.id)) queue.push(child.id)
      }
    }
  }
  return collected
}

const compareEntries = (
  a: DriveEntry,
  b: DriveEntry,
  sortBy: SortKey,
  sortDir: SortDir,
  inTrash: boolean,
): number => {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  let cmp = 0
  if (sortBy === 'name') {
    cmp = NAME_COLLATOR.compare(a.name, b.name)
  } else if (sortBy === 'size') {
    const sa = a.kind === 'file' ? a.size : -1
    const sb = b.kind === 'file' ? b.size : -1
    cmp = sa - sb
  } else {
    const ma = inTrash ? (a.trashedAt ?? a.updatedAt) : a.updatedAt
    const mb = inTrash ? (b.trashedAt ?? b.updatedAt) : b.updatedAt
    cmp = ma - mb
  }
  if (cmp === 0) cmp = NAME_COLLATOR.compare(a.name, b.name)
  return sortDir === 'asc' ? cmp : -cmp
}

export const listVisibleEntries = (
  index: DriveIndex,
  options: {
    view: DriveView
    folderId: string | null
    query?: string
    sortBy?: SortKey
    sortDir?: SortDir
  },
): VisibleItem[] => {
  const { view, folderId, query = '', sortBy = 'name', sortDir = 'asc' } = options
  const entries = index.entries
  const needle = query.trim().toLowerCase()
  const items: VisibleItem[] = []

  if (needle.length > 0) {
    const searchingTrash = view === 'trash'
    for (const entry of Object.values(entries)) {
      const trashed = isEffectivelyTrashed(entries, entry)
      if (searchingTrash ? entry.trashedAt === undefined : trashed) continue
      if (!entry.name.toLowerCase().includes(needle)) continue
      items.push({
        entry,
        locationLabel: getLocationLabel(entries, entry.parentId),
      })
    }
    items.sort((a, b) => compareEntries(a.entry, b.entry, sortBy, sortDir, searchingTrash))
    return items
  }

  if (view === 'my-drive') {
    for (const entry of Object.values(entries)) {
      if (folderId === null) {
        const parent = entry.parentId === null ? null : entries[entry.parentId]
        const atRoot = entry.parentId === null || !parent || parent.kind !== 'folder'
        if (!atRoot) continue
      } else if (entry.parentId !== folderId) {
        continue
      }
      if (isEffectivelyTrashed(entries, entry)) continue
      items.push({ entry })
    }
    items.sort((a, b) => compareEntries(a.entry, b.entry, sortBy, sortDir, false))
    return items
  }

  if (view === 'starred') {
    for (const entry of Object.values(entries)) {
      if (!entry.starred) continue
      if (isEffectivelyTrashed(entries, entry)) continue
      items.push({ entry, locationLabel: getLocationLabel(entries, entry.parentId) })
    }
    items.sort((a, b) => compareEntries(a.entry, b.entry, sortBy, sortDir, false))
    return items
  }

  if (view === 'recent') {
    for (const entry of Object.values(entries)) {
      if (entry.kind !== 'file') continue
      if (isEffectivelyTrashed(entries, entry)) continue
      items.push({ entry, locationLabel: getLocationLabel(entries, entry.parentId) })
    }
    items.sort((a, b) => compareEntries(a.entry, b.entry, sortBy, sortDir, false))
    return items
  }

  // Trash view shows top-level trashed entries rather than duplicating children under trashed folders.
  for (const entry of Object.values(entries)) {
    if (entry.trashedAt === undefined) continue
    if (entry.parentId !== null) {
      const parent = entries[entry.parentId]
      if (parent && isEffectivelyTrashed(entries, parent)) continue
    }
    items.push({ entry, locationLabel: getLocationLabel(entries, entry.parentId) })
  }
  items.sort((a, b) => compareEntries(a.entry, b.entry, sortBy, sortDir, true))
  return items
}

export const sanitizeSegment = (segment: string): string => {
  let cleaned = ''
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i)
    if (code === 0) continue
    cleaned += code < 0x20 || code === 0x7f ? '_' : segment[i]
  }
  cleaned = cleaned.trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'unnamed'
  return cleaned
}

const splitExtension = (fileName: string): [string, string] => {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0 || dot === fileName.length - 1) return [fileName, '']
  return [fileName.slice(0, dot), fileName.slice(dot)]
}

/** Sanitize and deduplicate relative paths for multi-file and folder ZIP archives. */
export const deduplicateZipPaths = <T extends { path: string }>(items: readonly T[]): Array<T & { archivePath: string }> => {
  const used = new Set<string>()
  return items.map((item) => {
    const rawParts = item.path.split(/[\\/]+/).filter(Boolean).map(sanitizeSegment)
    const parts = rawParts.length > 0 ? rawParts : ['unnamed']
    const leaf = parts[parts.length - 1] ?? 'unnamed'
    const dirPrefix = parts.slice(0, -1).join('/')
    const [stem, ext] = splitExtension(leaf)

    let candidate = dirPrefix ? `${dirPrefix}/${leaf}` : leaf
    let n = 1
    while (used.has(candidate.toLowerCase())) {
      const renamed = `${stem} (${n})${ext}`
      candidate = dirPrefix ? `${dirPrefix}/${renamed}` : renamed
      n++
    }
    used.add(candidate.toLowerCase())
    return { ...item, archivePath: candidate }
  })
}

export const countStoredObjects = (index: DriveIndex): number => {
  const urls = new Set<string>()
  for (const entry of Object.values(index.entries)) {
    if (entry.kind !== 'file') continue
    for (const replica of getFileReplicas(entry)) {
      if (replica.backendId === FKN_BACKEND_ID && replica.locator) urls.add(replica.locator)
    }
    if (entry.thumb) urls.add(entry.thumb.url)
  }
  return urls.size
}

/** Decimal units matching FKN account storage quotas: 1 MB = 1,000,000 bytes. */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1000) return `${Math.round(bytes)} B`
  const units = ['kB', 'MB', 'GB', 'TB'] as const
  let value = bytes
  let unit = -1
  do {
    value /= 1000
    unit++
  } while (value >= 1000 && unit < units.length - 1)
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

const DATE_FMT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})

const TIME_FMT = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export const formatTimestamp = (ms: number, now = Date.now()): string => {
  const diff = now - ms
  if (diff >= 0 && diff < 24 * 60 * 60 * 1000) {
    const a = new Date(ms)
    const b = new Date(now)
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()) {
      return TIME_FMT.format(a)
    }
  }
  return DATE_FMT.format(new Date(ms))
}
