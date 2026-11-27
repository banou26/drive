import type { DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { Selection, SelectionAction } from '../files/selection'
import type { Group, TileRow } from './layout'
import type { GridItem } from './tile'
import type { ThumbSource } from './use-thumb'

import { css } from '@emotion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { dropStyle } from '../files/list-style'
import { carriesFiles } from '../files/pick'
import { emptySelection } from '../files/selection'
import DayHeader from './day-header'
import { itemAbove, layout, rowOfItem, rowsIn } from './layout'
import Scrubber from './scrubber'
import Tile from './tile'

const wrapStyle = css`
  display: flex;
  flex: 1;
  min-height: 0;
`

const style = css`
  position: relative;
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  outline: none;
`

const hiddenBarStyle = css`
  scrollbar-width: none;
`

const rowStyle = css`
  position: absolute;
  right: 0;
  left: 0;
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

const OVERSCAN = 440

type Props = {
  label: string
  items: readonly GridItem[]
  groups: readonly Group[]
  thumbs: ThumbSource
  /** Without them the grid only opens items: no checks, no selection. */
  selection?: Selection
  dispatch?: (action: SelectionAction) => void
  onOpen: (index: number) => void
  onDelete?: () => void
  onDrop?: (transfer: DataTransfer) => void
  scrubber?: boolean
  empty: ReactNode
}

/** Justified rows of photos under day headers, drawn only near the viewport, as one focusable grid. */
const PhotoGrid = ({ label, items, groups, thumbs, selection = emptySelection, dispatch, onOpen, onDelete, onDrop, scrubber, empty }: Props) => {
  const ref = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ top: 0, height: 0, width: 0 })
  const [cursor, setCursor] = useState<number | null>(null)
  const [dropping, setDropping] = useState(false)
  const { rows, height } = useMemo(() => layout(groups, frame.width), [groups, frame.width])
  const ids = useMemo(() => items.map(item => item.id), [items])
  const firsts = useMemo(() => {
    const list: number[] = []
    let at = 0
    for (const group of groups) {
      list.push(at)
      at += group.aspects.length
    }
    return list
  }, [groups])
  const { start, end } = rowsIn(rows, frame.top, frame.height, OVERSCAN)
  const selecting = selection.selected.size > 0
  const active = cursor !== null && cursor < items.length ? cursor : null

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = () => setFrame({ top: element.scrollTop, height: element.clientHeight, width: element.clientWidth })
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])

  const shownRows = useRef(rows)
  useEffect(() => {
    shownRows.current = rows
  })

  useEffect(() => {
    const element = ref.current
    const rows = shownRows.current
    const row = active === null ? undefined : rows[rowOfItem(rows, active)]
    if (!element || !row) return
    if (row.top < element.scrollTop) element.scrollTop = row.top
    else if (row.top + row.height > element.scrollTop + element.clientHeight) element.scrollTop = row.top + row.height - element.clientHeight
  }, [active])

  const latest = useRef({ ids, selecting, dispatch, onOpen })
  useEffect(() => {
    latest.current = { ids, selecting, dispatch, onOpen }
  })

  const pick = useCallback((index: number, how: 'open' | 'toggle' | 'range', event: MouseEvent) => {
    const { ids: shown, selecting: on, dispatch: send, onOpen: open } = latest.current
    const id = shown[index]
    if (id === undefined) return
    event.preventDefault()
    ref.current?.focus({ preventScroll: true })
    setCursor(index)
    if (!send) open(index)
    else if (how === 'range') send({ type: 'extend', id, ids: shown })
    else if (how === 'toggle' || on) send({ type: 'toggle', id })
    else open(index)
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event
    const last = items.length - 1
    const go = (index: number) => setCursor(Math.min(last, Math.max(0, index)))
    if (last < 0) return
    if (key === 'ArrowRight') go(active === null ? 0 : active + 1)
    else if (key === 'ArrowLeft') go(active === null ? 0 : active - 1)
    else if (key === 'ArrowDown' || key === 'ArrowUp') go(active === null ? 0 : itemAbove(rows, active, key === 'ArrowDown' ? 1 : -1))
    else if (dispatch && (event.ctrlKey || event.metaKey) && key.toLowerCase() === 'a') dispatch({ type: 'all', ids })
    else if (key === 'Enter' && active !== null) onOpen(active)
    else if (dispatch && key === ' ' && active !== null) dispatch({ type: 'toggle', id: ids[active] as string })
    else if (key === 'Delete' && selecting && onDelete) onDelete()
    else if (dispatch && key === 'Escape' && selecting) dispatch({ type: 'clear' })
    else return
    event.preventDefault()
  }

  const over = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    setDropping(true)
  }

  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!onDrop || !carriesFiles(event.dataTransfer)) return
    event.preventDefault()
    setDropping(false)
    onDrop(event.dataTransfer)
  }

  const groupIds = (group: number) => ids.slice(firsts[group] ?? 0, (firsts[group] ?? 0) + (groups[group]?.aspects.length ?? 0))

  const tileRow = (row: TileRow) => (
    <div key={`t${row.start}`} role="row" css={rowStyle} style={{ top: row.top, height: row.height }}>
      {row.tiles.map((box, offset) => {
        const index = row.start + offset
        const item = items[index]
        return item ? (
          <Tile
            key={item.id}
            item={item}
            index={index}
            box={box}
            thumbs={thumbs}
            selectable={dispatch !== undefined}
            selected={selection.selected.has(item.id)}
            active={index === active}
            onPick={pick}
          />
        ) : null
      })}
    </div>
  )

  const activeRow = active === null ? -1 : rowOfItem(rows, active)
  const activeId = active !== null && activeRow >= start && activeRow < end ? ids[active] : undefined

  return (
    <div css={wrapStyle}>
      <div
        ref={ref}
        role="grid"
        aria-label={label}
        aria-multiselectable={dispatch !== undefined || undefined}
        aria-activedescendant={activeId === undefined ? undefined : `tile-${activeId}`}
        tabIndex={0}
        data-selecting={selecting || undefined}
        css={[style, scrubber && hiddenBarStyle, dropping && dropStyle]}
        onKeyDown={onKeyDown}
        onDragOver={over}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={drop}
      >
        <div style={{ position: 'relative', height }}>
          {rows.slice(start, end).map(row => ('tiles' in row ? tileRow(row) : (
            <DayHeader
              key={`h${row.day}`}
              label={row.label}
              top={row.top}
              height={row.height}
              checked={groupIds(row.group).every(id => selection.selected.has(id))}
              onToggle={dispatch && (() => {
                const day = groupIds(row.group)
                dispatch({ type: 'mark', ids: day, on: !day.every(id => selection.selected.has(id)) })
              })}
            />
          )))}
        </div>
        {items.length === 0 ? <div css={emptyStyle}>{empty}</div> : null}
      </div>
      {scrubber && rows.length > 0 ? (
        <Scrubber
          rows={rows}
          at={height > 0 ? frame.top / height : 0}
          onSeek={fraction => {
            if (ref.current) ref.current.scrollTop = fraction * height
          }}
        />
      ) : null}
    </div>
  )
}

export default PhotoGrid
