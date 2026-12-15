import type { RefObject } from 'react'
import type { Anchor } from '../shared/menu'
import type { FileDrag } from './file-drag'
import type { PickMode } from './item-controls'
import type { Row as RowData } from './listing'
import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { Download, EllipsisVertical, Link2, Share2 } from 'lucide-react'

import { isFile } from '../../domain/types'
import Button from '../shared/button'
import { formatDate, formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import { linkRow } from '../sharing/links'
import { useRunning } from '../sharing/stopping'
import { NARROW } from '../shell/top-bar-style'
import { ItemCheck, itemClick, ItemStar } from './item-controls'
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
  transition: background 100ms;

  [draggable='true'] { cursor: grab; }

  &:hover {
    background: var(--hover-wash);
  }

  &[aria-selected='true'] {
    background: var(--selected);
    border-color: var(--selected);
  }

  @media (hover: hover) {
    [data-reveal] { opacity: 0; }
  }

  &:hover [data-reveal], &[data-active] [data-reveal], &:focus-within [data-reveal] {
    opacity: 1;
  }
`

const nameStyle = css`
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;

  > svg {
    flex: none;
    color: var(--muted);
  }

  > span:first-of-type {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @container listing (max-width: 760px) {
    gap: 9px;
  }
`

const actionsStyle = css`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  min-width: 0;

  span { display: flex; }

  @container listing (max-width: 760px) {
    span:not([data-star]) { display: none; }

    @media (hover: none) {
      [data-star][data-reveal] { display: none; }
    }
  }

  ${NARROW} {
    button { height: 40px; width: 36px; }
  }
`

const locationStyle = css`
  display: block;
  width: fit-content;
  max-width: 100%;
  padding: 4px 0;
  border: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;

  &:hover {
    color: var(--accent);
    text-decoration: underline;
  }
`

type Props = {
  row: RowData
  index: number
  now: number
  location?: string
  updating?: UpdatingFile
  selected: boolean
  selecting: boolean
  touch: RefObject<boolean>
  active: boolean
  dropping: boolean
  showProviders?: boolean
  onPick: (row: RowData, how: PickMode) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
  onShare?: (row: RowData) => void
  onDownload?: (row: RowData) => void
  onLocate?: (row: RowData) => void
  onRetry?: (row: RowData) => void
  drag?: FileDrag
}

const Row = ({
  row, index, now, location, updating, selected, selecting, touch, active, dropping, showProviders, drag,
  onPick, onOpen, onMenu: menu, onStar, onShare, onDownload, onLocate, onRetry,
}: Props) => {
  const { node, date, size, link } = row
  const folder = !isFile(node)
  const running = useRunning()
  const shown = link ? linkRow(link, running) : null
  const onMenu = shown && shown.action !== 'menu' ? undefined : menu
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
      onClick={event => itemClick(event, row, selecting, touch.current, onPick, onOpen)}
      onDoubleClick={event => {
        if (!(event.target as Element).closest('button')) onOpen?.(row)
      }}
      onContextMenu={event => {
        if (!onMenu) return
        event.preventDefault()
        if (!selected) onPick(row, 'one')
        onMenu(row, { x: event.clientX, y: event.clientY })
      }}
    >
      <div role="gridcell" css={nameStyle}>
        <ItemCheck row={row} selected={selected} onPick={onPick} />
        <span title={node.name} {...drag?.source(row)}>{node.name}</span>
        {onShare && node.sharedAt !== null ? <Link2 size={16} aria-label="Shared" /> : null}
        {showProviders ? <ProviderBadges badges={row.providers} variant="inline" /> : null}
        {updating ? <UpdatingBadge updating={updating} variant="inline" /> : null}
        {shown?.action === 'retry' && onRetry ? (
          <Button
            kind="quiet"
            css={{ marginLeft: 'auto' }}
            onClick={event => {
              event.stopPropagation()
              onRetry(row)
            }}
          >
            Try again
          </Button>
        ) : null}
      </div>
      {location === undefined ? null : (
        <div role="gridcell" css={secondaryStyle} data-wide data-location>
          <button
            type="button"
            tabIndex={-1}
            css={[secondaryStyle, locationStyle]}
            title={`Show in ${location}`}
            onClick={event => {
              event.stopPropagation()
              onLocate?.(row)
            }}
          >{location}</button>
        </div>
      )}
      <div role="gridcell" css={secondaryStyle} data-wide title={new Date(date).toLocaleString()}>{formatDate(date, now)}</div>
      <div role="gridcell" css={secondaryStyle}>{shown ? shown.text : size === null ? '' : formatSize(size)}</div>
      <div role="gridcell" css={actionsStyle} onClick={event => {
        if ((event.target as Element).closest('button')) event.stopPropagation()
      }}>
        {onStar && !row.crawled ? (
          <span data-star data-reveal={!node.starred || undefined}><ItemStar row={row} onStar={onStar} /></span>
        ) : null}
        <span data-reveal>
          {onShare && !row.crawled ? <IconButton icon={Share2} label="Share" tabIndex={-1} onClick={() => onShare(row)} /> : null}
          {onDownload && !row.crawled?.folder ? <IconButton icon={Download} label="Download" tabIndex={-1} onClick={() => onDownload(row)} /> : null}
        </span>
        {onMenu ? (
          <IconButton
            icon={EllipsisVertical}
            label="More"
            aria-haspopup="menu"
            tabIndex={-1}
            onClick={event => onMenu(row, event.currentTarget)}
          />
        ) : null}
      </div>
    </div>
  )
}

export default Row
