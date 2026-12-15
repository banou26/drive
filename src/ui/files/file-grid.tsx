import type { KeyboardEvent, ReactNode } from 'react'
import type { Id, LibraryView } from '../../domain/types'
import type { ThumbSource } from '../photos/use-thumb'
import type { Anchor } from '../shared/menu'
import type { FileDrag } from './file-drag'
import type { Row as RowData } from './listing'
import type { PickMode } from './item-controls'
import type { Selection, SelectionAction } from './selection'
import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { EllipsisVertical, FileImage, FileVideo, Film } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'

import { isFile } from '../../domain/types'
import { itemAbove, rowOfItem, rowsIn } from '../photos/layout'
import { sliceKey, useLibraryThumbs, useThumb } from '../photos/use-thumb'
import { formatDate, formatSize } from '../shared/format'
import IconButton from '../shared/icon-button'
import { useViewport } from '../shared/use-virtual'
import { NARROW } from '../shell/top-bar-style'
import { cardHits, cardLayout } from './card-layout'
import FileIcon from './file-icon'
import { ItemCheck, itemClick, ItemStar } from './item-controls'
import { kindFor } from './kinds'
import { draggingStyle, dropStyle, emptyStyle } from './list-style'
import MarqueeBox from './marquee-box'
import ProviderBadges from './provider-badges'
import UpdatingBadge from './updating-badge'
import { useDropTarget } from './file-drag'
import { useMarquee } from './use-marquee'

const wrapStyle = css`
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  outline: none;

  &:focus-visible [data-active] {
    box-shadow: 0 0 0 2px var(--focus);
  }

  &:focus-visible:not(:has([data-active])) {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
`

const lineStyle = css`
  position: absolute;
  right: 0;
  left: 0;
`

const cardStyle = css`
  position: absolute;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0 10px 9px;
  border-radius: 13px;
  background: var(--bg);
  cursor: default;
  user-select: none;
  transition: background 120ms;

  [draggable='true'] { cursor: grab; }

  &[data-directory] {
    padding-block: 3px;
    background: var(--control);
  }

  &:hover {
    background: var(--control-hover);
  }

  &[aria-selected='true'] {
    background: var(--selected);
  }

  ${NARROW} {
    padding-inline: 8px;
  }
`

const titleStyle = css`
  display: flex;
  align-items: center;
  gap: 9px;
  height: 46px;
  margin: 0 -6px 0 2px;
  font-size: 14px;
  font-weight: 500;

  > span {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  ${NARROW} {
    gap: 5px;
    font-size: 13px;
  }
`

const iconBoxStyle = css`
  position: relative;
  display: grid;
  flex: 1;
  min-height: 0;
  place-items: center;
  overflow: hidden;
  border-radius: 8px;
  background: var(--surface);
  color: var(--muted);
`

const pictureStyle = css`
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: inherit;

  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    -webkit-touch-callout: none;
    pointer-events: none;
  }
`

const videoMarkStyle = css`
  position: absolute;
  bottom: 6px;
  left: 6px;
  display: flex;
  color: var(--on-photo);
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
`

const metaStyle = css`
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const metaRowStyle = css`
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin: 4px -4px -5px 2px;
  height: 32px;

  [aria-pressed='false'] {
    opacity: 0;
  }

  [role='gridcell']:hover &, [data-active] & {
    [aria-pressed='false'] { opacity: 1; }
  }

  @media (hover: none) {
    [aria-pressed='false'] { opacity: 1; }
  }
`

const folderDetailStyle = css`
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -2px 2px 6px;

  &:empty { display: none; }
  overflow: hidden;
`

/** The picture a file's card shows in place of its icon once loaded: `key` names it for `useThumb`. */
export type CardThumb = { key: string, video: boolean }

/** The card picture of a library file whose content has one; folders, links and files from a crawl have none. */
export const cardThumb = (view: LibraryView, row: RowData): CardThumb | undefined => {
  if (!isFile(row.node)) return undefined
  const content = view.contents.get(row.node.contentId)
  if (!content?.thumbs) return undefined
  return { key: sliceKey(content.thumbs.grid), video: content.media?.kind === 'video' }
}

// An image's or a video's icon, as only those have pictures, stays until the picture has loaded, and when it cannot.
const CardPicture = memo(({ thumb, source }: { thumb: CardThumb, source: ThumbSource }) => {
  const url = useThumb(thumb.key, source)
  const Icon = thumb.video ? FileVideo : FileImage
  return (
    <span css={pictureStyle}>
      {url ? <img src={url} alt="" draggable={false} /> : <Icon size={34} aria-hidden />}
      {url && thumb.video ? <span css={videoMarkStyle}><Film size={16} aria-hidden /></span> : null}
    </span>
  )
})

type Props = {
  label: string
  rows: readonly RowData[]
  location?: (row: RowData) => string
  updatingFor?: (row: RowData) => UpdatingFile | undefined
  /** The picture a file's card shows in place of its icon (`cardThumb`). */
  thumbOf?: (row: RowData) => CardThumb | undefined
  selection: Selection
  dispatch: (action: SelectionAction) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
  showProviders?: boolean
  onDelete?: () => void
  onRename?: (row: RowData) => void
  drag?: FileDrag
  parent?: Id | null
  empty: ReactNode
}

/** Responsive grid layout for unified Files view, showing provider tags over each item icon. */
const FileGrid = (props: Props) => {
  const { label, rows, location, updatingFor, thumbOf, selection, dispatch, onOpen, onMenu, onStar, drag, empty } = props
  const thumbs = useLibraryThumbs()
  const { ref, frame } = useViewport()
  const wasDraggingRef = useRef(false)
  const { target, handlers } = useDropTarget(drag, props.parent)
  const [now] = useState(Date.now)
  const ids = useMemo(() => rows.map(row => row.node.id), [rows])
  const selecting = selection.selected.size > 0 && ids.some(id => selection.selected.has(id))
  const folders = useMemo(() => {
    const index = rows.findIndex(row => isFile(row.node))
    return index < 0 ? rows.length : index
  }, [rows])
  const details = !!(location || props.showProviders)
  const { lines, height, columns } = useMemo(
    () => cardLayout(frame.width, rows.length, folders, details),
    [frame.width, rows.length, folders, details],
  )
  const { start, end } = rowsIn(lines, frame.top, frame.height, 440)
  const activeIndex = selection.active === null ? -1 : ids.indexOf(selection.active)
  const activeRow = rows[activeIndex]
  const activeLine = activeRow ? rowOfItem(lines, activeIndex) : -1
  const marquee = useMarquee({
    containerRef: ref,
    ids,
    selection,
    dispatch,
    hitTest: rect => cardHits(ids, lines, rect),
  })

  useEffect(() => {
    const justEnded = wasDraggingRef.current && !marquee.dragging
    wasDraggingRef.current = marquee.dragging
    const line = lines[activeLine]
    const scroller = ref.current
    if (!line || !scroller || marquee.dragging || justEnded) return
    if (line.top < scroller.scrollTop) scroller.scrollTop = line.top
    else if (line.top + line.height > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = line.top + line.height - scroller.clientHeight
    }
  }, [activeLine, lines, marquee.dragging, ref])

  const verticalStep = (by: 1 | -1) =>
    activeIndex < 0 || !lines.length ? by : itemAbove(lines, activeIndex, by) - activeIndex

  const pick = (row: RowData, how: PickMode) => {
    ref.current?.focus({ preventScroll: true })
    const id = row.node.id
    dispatch(how === 'range' ? { type: 'range', id, ids } : how === 'toggle' ? { type: 'toggle', id } : { type: 'click', id })
  }

  const move = (by: number, extend: boolean) => dispatch({ type: 'move', by, extend, ids })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    const command = event.ctrlKey || event.metaKey
    const key = event.key
    if (key === 'ArrowRight') move(1, event.shiftKey)
    else if (key === 'ArrowLeft') move(-1, event.shiftKey)
    else if (key === 'ArrowDown') move(verticalStep(1), event.shiftKey)
    else if (key === 'ArrowUp') move(verticalStep(-1), event.shiftKey)
    else if (key === 'Home' || key === 'End') move(key === 'End' ? Infinity : -Infinity, event.shiftKey)
    else if (command && key.toLowerCase() === 'a') dispatch({ type: 'all', ids })
    else if (key === ' ' && activeRow && (command || !onOpen || !isFile(activeRow.node))) pick(activeRow, 'toggle')
    else if ((key === 'Enter' || key === ' ') && activeRow && onOpen) onOpen(activeRow)
    else if (key === 'Delete' && props.onDelete && selection.selected.size > 0) props.onDelete()
    else if (key === 'F2' && activeRow && props.onRename) props.onRename(activeRow)
    else if (key === 'Escape' && selection.selected.size > 0) dispatch({ type: 'clear' })
    else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && activeRow && onMenu) {
      const element = document.getElementById(`card-${activeRow.node.id}`)
      if (element) onMenu(activeRow, element)
    } else return
    event.preventDefault()
  }

  return (
    <div
      ref={ref}
      role="grid"
      aria-label={label}
      aria-multiselectable
      aria-colcount={columns}
      aria-rowcount={lines.length}
      aria-activedescendant={activeRow && activeLine >= start && activeLine < end ? `card-${activeRow.node.id}` : undefined}
      tabIndex={0}
      css={[wrapStyle, target === null && dropStyle, marquee.dragging && draggingStyle]}
      onKeyDown={onKeyDown}
      onPointerDown={marquee.onPointerDown}
      onClickCapture={marquee.onClickCapture}
      {...handlers}
      onClick={event => {
        if (!(event.target as Element).closest('[data-item-id]')) dispatch({ type: 'clear' })
      }}
    >
      {rows.length === 0 ? (
        <div css={emptyStyle}>{empty}</div>
      ) : (
        <div role="rowgroup" style={{ position: 'relative', height }}>
          {lines.slice(start, end).map((line, at) => (
            <div role="row" key={line.start} aria-rowindex={start + at + 1} css={lineStyle} style={{ top: line.top, height: line.height }}>
              {line.tiles.map((box, column) => {
                const row = rows[line.start + column]
                if (!row) return null
                const { node, size, date, link } = row
                const folder = !isFile(node)
                const selected = selection.selected.has(node.id)
                const active = node.id === selection.active
                const loc = location?.(row)
                const updating = updatingFor?.(row)
                const thumb = thumbOf?.(row)
                const detail = [
                  size === null ? '' : formatSize(size),
                  loc || formatDate(date, now),
                ].filter(Boolean).join(' · ')
                return (
                  <div
                    key={node.id}
                    role="gridcell"
                    id={`card-${node.id}`}
                    data-item-id={node.id}
                    data-directory={folder || undefined}
                    aria-colindex={column + 1}
                    style={box}
                    aria-label={node.name}
                    aria-selected={selected}
                    data-active={active || undefined}
                    data-folder={folder && !link && !row.crawled ? node.id : undefined}
                    css={[cardStyle, target === node.id && dropStyle]}
                    onClick={event => itemClick(event, row, selecting, marquee.touch.current, pick, onOpen)}
                    onDoubleClick={event => {
                      if (!(event.target as Element).closest('button')) onOpen?.(row)
                    }}
                    onContextMenu={event => {
                      if (!onMenu) return
                      event.preventDefault()
                      if (!selected) pick(row, 'one')
                      onMenu(row, { x: event.clientX, y: event.clientY })
                    }}
                  >
                    <div css={titleStyle}>
                      <ItemCheck row={row} selected={selected} onPick={pick} />
                      <span title={node.name} {...drag?.source(row)}>{node.name}</span>
                      {folder && node.starred && onStar ? <ItemStar row={row} onStar={onStar} /> : null}
                      {onMenu ? (
                        <IconButton
                          icon={EllipsisVertical}
                          label="More"
                          aria-haspopup="menu"
                          tabIndex={-1}
                          onClick={event => {
                            event.stopPropagation()
                            onMenu(row, event.currentTarget)
                          }}
                        />
                      ) : null}
                    </div>
                    {folder ? (
                      <div css={folderDetailStyle}>
                        {loc ? <span css={metaStyle} title={loc}>{loc}</span> : null}
                        {props.showProviders ? <ProviderBadges badges={row.providers} variant="inline" /> : null}
                      </div>
                    ) : (
                      <>
                        <div css={iconBoxStyle} {...drag?.source(row)}>
                          {thumb ? <CardPicture thumb={thumb} source={thumbs} /> : <FileIcon kind={kindFor(row)} size={58} />}
                          {props.showProviders ? <ProviderBadges badges={row.providers} variant="overlay" /> : null}
                        </div>
                        <div css={metaRowStyle}>
                          <span css={metaStyle} title={detail}>{detail}</span>
                          {updating ? <UpdatingBadge updating={updating} variant="meta" /> : null}
                          {onStar && !row.crawled ? <ItemStar row={row} onStar={onStar} /> : null}
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
      <MarqueeBox rect={marquee.rect} />
    </div>
  )
}

export default FileGrid
