import type { ShareManifest } from '../../domain/types'
import type { Sort } from '../files/listing'
import type { Entry } from './listing'
import type { Place } from './place'

import { css } from '@emotion/react'
import { ChevronRight, File, Folder } from 'lucide-react'
import { useState } from 'react'

import { crumbsStyle, crumbStyle } from '../files/breadcrumb'
import ListHeader from '../files/list-header'
import { columnsStyle, HEADER_HEIGHT, ROW_HEIGHT, secondaryStyle } from '../files/list-style'
import { toolbarStyle } from '../files/toolbar'
import { formatDate, formatSize } from '../shared/format'
import { useVirtual } from '../shared/use-virtual'
import { trailOf } from './listing'

const listStyle = css`
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
`

const rowStyle = css`
  position: absolute;
  right: 0;
  left: 0;
  height: ${ROW_HEIGHT}px;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
  transition: background 120ms;

  &:hover {
    background: var(--hover-wash);
  }
`

const nameStyle = css`
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;

  > svg {
    flex: none;
    color: var(--muted);
  }

  button {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    outline: none;
    cursor: pointer;
  }

  button::after {
    position: absolute;
    inset: 0;
    content: '';
  }

  button:focus-visible::after {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
`

const plainStyle = css`
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
`

const emptyStyle = css`
  padding: 64px 16px;
  color: var(--muted);
  font-size: 14px;
  text-align: center;
`

type Props = { manifest: ShareManifest, folder: number, entries: readonly Entry[], sort: Sort, onSort: (sort: Sort) => void, onOpen: (place: Place) => void }

/** A folder link's open folder: where it is, then its folders and files. No selection and no menus. */
const FolderView = ({ manifest, folder, entries, sort, onSort, onOpen }: Props) => {
  const { ref, start, end } = useVirtual(entries.length, ROW_HEIGHT, HEADER_HEIGHT)
  const [now] = useState(Date.now)

  return (
    <>
      <div css={toolbarStyle}>
        <nav aria-label="Folder path" css={{ minWidth: 0 }}>
          <ol css={crumbsStyle}>
            {trailOf(manifest, folder).map((index, at) => (
              <li key={index}>
                {at > 0 ? <ChevronRight size={16} aria-hidden /> : null}
                <button
                  type="button"
                  css={[plainStyle, crumbStyle]}
                  aria-current={index === folder ? 'page' : undefined}
                  onClick={() => onOpen({ folder: index, item: null })}
                >
                  {manifest.folders[index]?.name}
                </button>
              </li>
            ))}
          </ol>
        </nav>
      </div>
      <div ref={ref} role="table" aria-label={manifest.folders[folder]?.name} aria-rowcount={entries.length + 1} css={listStyle}>
        <ListHeader sort={sort} onSort={onSort} dateLabel="Modified" location={false} actions={false} />
        <div role="rowgroup" style={{ position: 'relative', height: entries.length * ROW_HEIGHT }}>
          {entries.slice(start, end).map((entry, offset) => {
            const index = start + offset
            const file = 'file' in entry
            return (
              <div key={file ? `f${entry.file}` : `d${entry.folder}`} role="row" aria-rowindex={index + 2} css={[columnsStyle(false), rowStyle]} style={{ top: index * ROW_HEIGHT }}>
                <div role="cell" css={nameStyle}>
                  {file ? <File size={16} aria-hidden /> : <Folder size={16} aria-hidden />}
                  <button type="button" css={plainStyle} onClick={() => onOpen(file ? { folder, item: entry.file } : { folder: entry.folder, item: null })}>
                    {entry.name}
                  </button>
                </div>
                <div role="cell" css={secondaryStyle} data-wide>{file ? formatDate(entry.modifiedAt, now) : ''}</div>
                <div role="cell" css={secondaryStyle}>{file ? formatSize(entry.size) : ''}</div>
                <div aria-hidden />
              </div>
            )
          })}
        </div>
        {entries.length === 0 ? <div css={emptyStyle}>This folder is empty</div> : null}
      </div>
    </>
  )
}

export default FolderView
