import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import type { Id } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { Row as RowData, Sort } from './listing'
import type { PickMode } from './row'
import type { Selection, SelectionAction } from './selection'
import type { UpdatingFile } from './updating'

import { css } from '@emotion/react'
import { useEffect, useRef, useState } from 'react'

import { useVirtual } from '../shared/use-virtual'
import ListHeader from './list-header'
import { dropStyle, HEADER_HEIGHT, marqueeBoxStyle, ROW_HEIGHT } from './list-style'
import { listHits } from './marquee'
import { carriesFiles } from './pick'
import Row from './row'
import { useMarquee } from './use-marquee'

const style = css`
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  outline: none;

  &:focus-visible [data-active] {
    box-shadow: inset 0 0 0 2px var(--focus);
  }

  &:focus-visible:not(:has([data-active])) {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
`

const draggingStyle = css`
  user-select: none;
`

const emptyStyle = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 64px 16px;
  color: var(--muted);
  font-size: 14px;
`

/** Where a drag over the list would drop: a folder row, or the list itself as `null`. */
type Target = Id | null | undefined

type Props = {
  label: string
  rows: readonly RowData[]
  sort: Sort
  onSort: (sort: Sort) => void
  dateLabel: string
  location?: (row: RowData) => string
  updatingFor?: (row: RowData) => UpdatingFile | undefined
  selection: Selection
  dispatch: (action: SelectionAction) => void
  onOpen?: (row: RowData) => void
  onMenu?: (row: RowData, anchor: Anchor) => void
  onStar?: (row: RowData) => void
  onRetry?: (row: RowData) => void
  onDelete?: () => void
  onRename?: (row: RowData) => void
  onDrop?: (target: Id | null, transfer: DataTransfer) => void
  empty: ReactNode
}

/** One focusable grid over a virtual window of rows: the keyboard moves an active row instead of focus. */
const FileList = (props: Props) => {
  const { label, rows, sort, onSort, dateLabel, location, updatingFor, selection, dispatch, onOpen, onMenu, onStar, onDrop, empty } = props
  const { ref, start, end, viewport } = useVirtual(rows.length, ROW_HEIGHT, HEADER_HEIGHT)
  const rowGroupRef = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<Target>(undefined)
  const ids = rows.map(row => row.node.id)
  const activeIndex = selection.active === null ? -1 : ids.indexOf(selection.active)
  const activeRow = rows[activeIndex]
  const [now] = useState(Date.now)
  const marquee = useMarquee({
    containerRef: ref,
    ids,
    selection,
    dispatch,
    headerHeight: HEADER_HEIGHT,
    hitTest: rect => listHits(ids, rect, ROW_HEIGHT, HEADER_HEIGHT),
  })

  useEffect(() => {
    const element = ref.current
    if (!element || activeIndex < 0 || marquee.dragging) return
    const top = activeIndex * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT + HEADER_HEIGHT
    if (top < element.scrollTop) element.scrollTop = top
    else if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight
  }, [activeIndex, marquee.dragging, ref])

  const pick = (row: RowData, how: PickMode) => {
    ref.current?.focus({ preventScroll: true })
    const id = row.node.id
    dispatch(how === 'range' ? { type: 'range', id, ids } : how === 'toggle' ? { type: 'toggle', id } : { type: 'click', id })
  }

  const move = (by: number, extend: boolean) => dispatch({ type: 'move', by, extend, ids })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const command = event.ctrlKey || event.metaKey
    const key = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') move(key === 'ArrowDown' ? 1 : -1, event.shiftKey)
    else if (key === 'PageDown' || key === 'PageUp') move(key === 'PageDown' ? viewport : -viewport, event.shiftKey)
    else if (key === 'Home' || key === 'End') move(key === 'End' ? Infinity : -Infinity, event.shiftKey)
    else if (command && key.toLowerCase() === 'a') dispatch({ type: 'all', ids })
    else if (key === 'Enter' && activeRow && onOpen) onOpen(activeRow)
    else if (key === 'Delete' && props.onDelete && selection.selected.size > 0) props.onDelete()
    else if (key === 'F2' && activeRow && props.onRename) props.onRename(activeRow)
    else if (key === 'Escape' && selection.selected.size > 0) dispatch({ type: 'clear' })
    else if ((key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) && activeRow && onMenu) {
      const element = document.getElementById(`row-${activeRow.node.id}`)
      if (element) onMenu(activeRow, element)
    } else return
    event.preventDefault()
  }

  const over = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    const folder = (event.target as HTMLElement).closest<HTMLElement>('[data-folder]')?.dataset.folder
    setTarget(folder ?? null)
  }

  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    const folder = (event.target as HTMLElement).closest<HTMLElement>('[data-folder]')?.dataset.folder
    setTarget(undefined)
    onDrop(folder ?? null, event.dataTransfer)
  }

  const visible = activeIndex >= start && activeIndex < end

  return (
    <div
      ref={ref}
      role="grid"
      aria-label={label}
      aria-multiselectable
      aria-rowcount={rows.length + 1}
      aria-colcount={location ? 5 : 4}
      aria-activedescendant={visible && activeRow ? `row-${activeRow.node.id}` : undefined}
      tabIndex={0}
      css={[style, target === null && dropStyle, marquee.dragging && draggingStyle]}
      onKeyDown={onKeyDown}
      onPointerDown={marquee.onPointerDown}
      onClickCapture={marquee.onClickCapture}
      onDragOver={over}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined)
      }}
      onDrop={drop}
      onClick={event => {
        if (event.target === event.currentTarget || event.target === rowGroupRef.current) dispatch({ type: 'clear' })
      }}
    >
      <ListHeader sort={sort} onSort={onSort} dateLabel={dateLabel} location={location !== undefined} />
      <div ref={rowGroupRef} role="rowgroup" style={{ position: 'relative', height: rows.length * ROW_HEIGHT }}>
        {rows.slice(start, end).map((row, offset) => (
          <Row
            key={row.node.id}
            row={row}
            index={start + offset}
            now={now}
            location={location?.(row)}
            updating={updatingFor?.(row)}
            selected={selection.selected.has(row.node.id)}
            active={row.node.id === selection.active}
            dropping={target === row.node.id}
            onPick={pick}
            onOpen={onOpen}
            onMenu={onMenu}
            onStar={onStar}
            onRetry={props.onRetry}
          />
        ))}
      </div>
      {marquee.rect ? (
        <div
          data-marquee
          aria-hidden
          css={marqueeBoxStyle}
          style={{
            left: marquee.rect.left,
            top: marquee.rect.top,
            width: marquee.rect.right - marquee.rect.left,
            height: marquee.rect.bottom - marquee.rect.top,
          }}
        />
      ) : null}
      {rows.length === 0 ? <div css={emptyStyle}>{empty}</div> : null}
    </div>
  )
}

export default FileList
