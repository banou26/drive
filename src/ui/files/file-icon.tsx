import type { FileKind } from './kinds'

import { File, Folder, Images } from 'lucide-react'

const color = {
  document: '#3573db',
  sheet: '#188458',
  slides: '#d88412',
  pdf: '#d7433a',
  image: '#c23f75',
  video: '#8554c9',
  audio: '#9154b1',
  archive: '#b67722',
  code: '#187887',
}

const marks = {
  document: <path d="M7 11h10M7 14h10M7 17h6" />,
  sheet: <path d="M7 10.5h10v7H7zM7 14h10M10.5 11v6" />,
  slides: <path d="M6.5 10.5h11v7h-11zM10 20h4" />,
  pdf: <path d="M6.5 17.5v-6h1.4a1.7 1.7 0 0 1 0 3.4H6.5m5 2.6v-6h.6c3.3 0 3.3 6 0 6zm5 0v-6H19m-2.5 2.8h2" />,
  image: <><circle cx="8.5" cy="11" r="1.5" fill="white" stroke="none" /><path d="m6 18 4-4 2.5 2.5 3.5-4 2 2.5v3z" fill="white" stroke="none" /></>,
  video: <path d="M9 10v9l8-4.5z" fill="white" stroke="none" />,
  audio: <><path d="M14 16.5v-7l3 1" /><circle cx="11.5" cy="16.5" r="2.5" fill="white" stroke="none" /></>,
  archive: <path d="M10 3h1m-3 2h1m1 2h1M8 9h1m1 2h1m-3 3h3v4H8z" />,
  code: <path d="m9 12-3 3 3 3m6-6 3 3-3 3m-2-7-2 8" />,
}

/** The same file marks at row, tile and menu sizes. */
const FileIcon = ({ kind, size = 23 }: { kind: FileKind | 'album', size?: number }) => {
  if (kind === 'folder') return <Folder size={size} aria-hidden fill="currentColor" strokeWidth={1.25} />
  if (kind === 'album') return <Images size={size} aria-hidden />
  if (kind === 'other') return <File size={size} aria-hidden />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none">
      <path fill={color[kind]} d="M5 1h9l7 7v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Z" />
      <path fill="#fff" opacity=".44" d="M14 1v5a2 2 0 0 0 2 2h5Z" />
      <g stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth={kind === 'pdf' ? 1.25 : 1.5}>
        {marks[kind]}
      </g>
    </svg>
  )
}

export default FileIcon
