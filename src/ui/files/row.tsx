import type { Anchor } from '../shared/menu'
import type { Row as RowData } from './listing'
import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { Ellipsis, File, Folder, Images, Star } from 'lucide-react'

import { isFile } from '../../domain/types'
import Button from '../shared/button'
import { formatDate, formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import { linkRow } from '../sharing/links'
import { useRunning } from '../sharing/stopping'
import { columnsStyle, dropStyle, ROW_HEIGHT, secondaryStyle } from './list-style'
import ProviderBadges from './provider-badges'
import UpdatingBadge from './updating-badge'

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
  updating?: UpdatingFile
  selected: boolean
  active: boolean
  dropping: boolean
  onPick: (row: RowData, how: PickMode) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
  onRetry?: (row: RowData) => void
}

const retryStyle = css`
  margin-left: auto;
`

const Row = ({ row, index, now, location, updating, selected, active, dropping, onPick, onOpen, onMenu: menu, onStar, onRetry }: Props) => {
  const { node, date, size, link } = row
  const folder = !isFile(node)
  const running = useRunning()
  const shown = link ? linkRow(link, running) : null
  const onMenu = shown && shown.action !== 'menu' ? undefined : menu
  const Icon = link?.kind === 'album' ? Images : folder ? Folder : File
  return (
    <div
      role="row"
      id={`row-${node.id}`}
      aria-rowindex={index + 2}
      aria-selected={selected}
      data-active={active || undefined}
      data-folder={folder && !link && !row.crawled ? node.id : undefined}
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
        <Icon size={16} aria-hidden />
        <span>{node.name}</span>
        <ProviderBadges badges={row.providers} variant="inline" />
        {updating ? <UpdatingBadge updating={updating} variant="inline" /> : null}
        {shown?.action === 'retry' && onRetry ? (
          <Button
            kind="quiet"
            css={retryStyle}
            onClick={event => {
              event.stopPropagation()
              onRetry(row)
            }}
          >
            Try again
          </Button>
        ) : null}
        {onStar && !row.crawled ? (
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
      <div role="gridcell" css={secondaryStyle}>{shown ? shown.text : size === null ? '' : formatSize(size)}</div>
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
