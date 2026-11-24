import { File, FileArchive, FileCode, FileText, Film, Folder, Image, Music } from 'lucide-react'

import type { DriveEntry } from '../drive/types'

const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst'])
const CODE_EXTS = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'yml', 'yaml', 'toml', 'xml', 'html', 'htm', 'css', 'py', 'rs', 'go', 'sh'])
const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'log', 'ini', 'conf'])

const extOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

export const FileIcon = ({ entry, size = 18 }: { entry: Pick<DriveEntry, 'kind' | 'name'> & { mime?: string }, size?: number }) => {
  if (entry.kind === 'folder') return <Folder size={size} strokeWidth={1.8} />
  const mime = (entry.mime ?? '').toLowerCase()
  const ext = extOf(entry.name)

  if (mime.startsWith('image/')) return <Image size={size} strokeWidth={1.8} />
  if (mime.startsWith('video/')) return <Film size={size} strokeWidth={1.8} />
  if (mime.startsWith('audio/')) return <Music size={size} strokeWidth={1.8} />
  if (ARCHIVE_EXTS.has(ext) || mime.includes('zip') || mime.includes('compressed')) {
    return <FileArchive size={size} strokeWidth={1.8} />
  }
  if (CODE_EXTS.has(ext) || mime.includes('json') || mime.includes('xml') || mime.includes('javascript')) {
    return <FileCode size={size} strokeWidth={1.8} />
  }
  if (TEXT_EXTS.has(ext) || mime.startsWith('text/')) {
    return <FileText size={size} strokeWidth={1.8} />
  }
  return <File size={size} strokeWidth={1.8} />
}
