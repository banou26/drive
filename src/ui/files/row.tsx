import type { Anchor } from '../shared/menu'
import type { Row as RowData } from './listing'

import { css } from '@emotion/react'
import { Ellipsis, File, Folder, Star } from 'lucide-react'

import { isFile } from '../../domain/types'
import { formatDate, formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import { columnsStyle, dropStyle, ROW_HEIGHT, secondaryStyle } from './list-style'

const style = css`
  position: absolute;
  right: 0;
  left: 0;
  height: ${ROW_HEIGHT}px;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
  cursor: default;
  user-select: none;
  transition: background 120ms;

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-selected='true'] {
    background: var(--accent-wash);
  }

  .reveal {
    opacity: 0;
  }

  &:hover .reveal, &[data-active] .reveal, .reveal:focus-visible, .reveal[data-on] {
    opacity: 1;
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

  > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const starredStyle = css`
  color: var(--accent);
`

export type PickMode = 'one' | 'toggle' | 'range'

type Props = {
  row: RowData
  index: number
  now: number
  location?: string
  selected: boolean
  active: boolean
  dropping: boolean
  onPick: (row: RowData, how: PickMode) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
}

const Row = ({ row, index, now, location, selected, active, dropping, onPick, onOpen, onMenu, onStar }: Props) => {
  const { node, date, size } = row
  const folder = !isFile(node)
  return (
    <div
      role="row"
      id={`row-${node.id}`}
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-active={active || undefined}
      data-folder={folder ? node.id : undefined}
      css={[columnsStyle(location !== undefined), style, dropping && dropStyle]}
      style={{ top: index * ROW_HEIGHT }}
      onClick={event => onPick(row, event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'one')}
      onDoubleClick={() => onOpen?.(row)}
      onContextMenu={event => {
        if (!onMenu) return
        event.preventDefault()
        if (!selected) onPick(row, 'one')
        onMenu(row, { x: event.clientX, y: event.clientY })
      }}
    >
      <div role="gridcell" css={nameStyle}>
        {folder ? <Folder size={16} aria-hidden /> : <File size={16} aria-hidden />}
        <span>{node.name}</span>
        {onStar ? (
          <span className="reveal" data-on={node.starred || undefined} css={node.starred && starredStyle}>
            <IconButton
              icon={Star}
              fill={node.starred}
              label={node.starred ? 'Unstar' : 'Star'}
              aria-pressed={node.starred}
              tabIndex={-1}
              onClick={event => {
                event.stopPropagation()
                onStar(row)
              }}
            />
          </span>
        ) : null}
      </div>
      {location === undefined ? null : <div role="gridcell" css={secondaryStyle} data-wide>{location}</div>}
      <div role="gridcell" css={secondaryStyle} data-wide>{formatDate(date, now)}</div>
      <div role="gridcell" css={secondaryStyle}>{size === null ? '' : formatSize(size)}</div>
      <div role="gridcell">
        {onMenu ? (
          <span className="reveal">
            <IconButton
              icon={Ellipsis}
              label="More"
              aria-haspopup="menu"
              tabIndex={-1}
              onClick={event => {
                event.stopPropagation()
                onMenu(row, event.currentTarget)
              }}
            />
          </span>
        ) : null}
      </div>
    </div>
  )
}

export default Row
