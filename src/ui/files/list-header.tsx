import type { Sort, SortKey } from './listing'

import { css } from '@emotion/react'
import { ChevronDown, ChevronUp } from 'lucide-react'

import { columnsStyle, HEADER_HEIGHT } from './list-style'

const style = css`
  position: sticky;
  top: 0;
  z-index: 1;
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
  height: 28px;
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

const FIRST_DIR: Record<SortKey, Sort['dir']> = { name: 'asc', date: 'desc', size: 'desc' }

type Props = { sort: Sort, onSort: (sort: Sort) => void, dateLabel: string, location: boolean, actions?: boolean }

const ListHeader = ({ sort, onSort, dateLabel, location, actions = true }: Props) => {
  const column = (key: SortKey, label: string, wide = false) => {
    const active = sort.key === key
    const Arrow = sort.dir === 'asc' ? ChevronUp : ChevronDown
    return (
      <div
        role="columnheader"
        css={cellStyle}
        data-wide={wide || undefined}
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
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
      {location ? <div role="columnheader" css={cellStyle} data-wide>Location</div> : null}
      {column('date', dateLabel, true)}
      {column('size', 'Size')}
      {actions ? <div role="columnheader" aria-label="Actions" /> : <div aria-hidden />}
    </div>
  )
}

export default ListHeader
