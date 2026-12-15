import type { Sort, SortKey } from './listing'

import { css } from '@emotion/react'
import { ArrowDown, ArrowUp, Check, Minus } from 'lucide-react'

import { columnsStyle, HEADER_HEIGHT } from './list-style'

const style = css`
  position: sticky;
  top: 0;
  z-index: 3;
  height: ${HEADER_HEIGHT}px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  font-size: 13px;
`

const cellStyle = css`
  display: flex;
  align-items: center;
  min-width: 0;
`

const sortStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  font-weight: 500;
  margin-left: -6px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-size: 13px;
  cursor: pointer;

  &:hover {
    background: var(--hover-wash);
    color: var(--text);
  }
`

const checkStyle = css`
  display: grid;
  flex: none;
  width: 36px;
  height: 36px;
  margin: 0 10px 0 -6px;
  padding: 0;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;

  &:hover { background: var(--hover-wash); }

  span {
    display: grid;
    width: 16px;
    height: 16px;
    place-items: center;
    border: 1.5px solid var(--border-ctrl);
    border-radius: 4px;
  }

  &[aria-checked]:not([aria-checked='false']) span {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink);
  }
`

const FIRST_DIR: Record<SortKey, Sort['dir']> = { name: 'asc', date: 'desc', size: 'desc' }

type Props = {
  sort: Sort
  onSort: (sort: Sort) => void
  dateLabel: string
  location: boolean
  actions?: boolean
  checked?: boolean | 'mixed'
  onCheck?: () => void
}

const ListHeader = ({ sort, onSort, dateLabel, location, actions = true, checked, onCheck }: Props) => {
  const column = (key: SortKey, label: string, wide = false) => {
    const active = sort.key === key
    const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown
    return (
      <div
        role="columnheader"
        css={cellStyle}
        data-wide={wide || undefined}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        {key === 'name' && onCheck ? (
          <button type="button" css={checkStyle} role="checkbox" aria-checked={checked} aria-label="Select all" onClick={onCheck}>
            <span>{checked === 'mixed' ? <Minus size={14} aria-hidden /> : checked ? <Check size={14} aria-hidden /> : null}</span>
          </button>
        ) : null}
        <button
          type="button"
          css={sortStyle}
          onClick={() => onSort(active ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: FIRST_DIR[key] })}
        >
          {label}
          {active ? <Arrow size={16} aria-hidden /> : null}
        </button>
      </div>
    )
  }

  return (
    <div role="row" aria-rowindex={1} css={[columnsStyle(location), style]}>
      {column('name', 'Name')}
      {location ? <div role="columnheader" css={cellStyle} data-wide data-location>Location</div> : null}
      {column('date', dateLabel, true)}
      {column('size', 'Size')}
      {actions ? <div role="columnheader" aria-label="Actions" /> : <div aria-hidden />}
    </div>
  )
}

export default ListHeader
