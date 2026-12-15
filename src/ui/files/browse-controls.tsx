import type { ReactNode } from 'react'
import type { FileFilters, FileKind } from './kinds'
import type { Sort } from './listing'
import type { FilesViewMode } from './view-mode'

import { css } from '@emotion/react'
import { ArrowDownUp, Check, ChevronDown, Info, LayoutGrid, List, X } from 'lucide-react'
import { useState } from 'react'
import { useLocation, useSearch } from 'wouter'

import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { hideNarrow, NARROW } from '../shell/top-bar-style'
import FileIcon from './file-icon'
import { DATES, KINDS } from './kinds'
import Toolbar from './toolbar'

const switchStyle = css`
  display: flex;
  flex: none;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: 22px;

  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    width: 56px;
    height: 34px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }

  button + button {
    border-left: 1px solid var(--border-strong);
  }

  button:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  button[aria-pressed='true'] {
    background: var(--selected);
    color: var(--text);
  }

  button:focus-visible {
    outline-offset: -3px;
    border-radius: 18px;
  }

  ${NARROW} {
    button { width: 40px; height: 36px; }
  }
`

const titleStyle = css`
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;

  h1 {
    margin: 0;
    overflow: hidden;
    font-size: 22px;
    font-weight: 500;
    letter-spacing: -0.3px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  ${NARROW} {
    h1 { font-size: 19px; }
  }
`

const sortStyle = css`
  flex: none;

  @media (min-width: 920px) {
    &[data-list] { display: none; }
  }
`

const sorts: Array<[string, Sort]> = [
  ['Name, A to Z', { key: 'name', dir: 'asc' }],
  ['Name, Z to A', { key: 'name', dir: 'desc' }],
  ['Newest first', { key: 'date', dir: 'desc' }],
  ['Oldest first', { key: 'date', dir: 'asc' }],
  ['Largest first', { key: 'size', dir: 'desc' }],
  ['Smallest first', { key: 'size', dir: 'asc' }],
]

type HeaderProps = {
  children: ReactNode
  mode: FilesViewMode
  onMode: (mode: FilesViewMode) => void
  sort: Sort
  onSort: (sort: Sort) => void
  details: boolean
  onDetails: () => void
}

/** The path and view controls stay in place when the selection changes. */
export const BrowseHeader = ({ children, mode, onMode, sort, onSort, details, onDetails }: HeaderProps) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <Toolbar>
      <div css={titleStyle}>{children}</div>
      <div css={sortStyle} data-list={mode === 'list' || undefined}>
        <IconButton
          icon={ArrowDownUp}
          label="Sort by"
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          onClick={event => setAnchor(anchor ? null : event.currentTarget)}
        />
        {anchor ? (
          <Menu anchor={anchor} label="Sort by" onClose={() => setAnchor(null)}>
            {sorts.map(([label, value]) => (
              <MenuItem key={label} checked={value.key === sort.key && value.dir === sort.dir} onSelect={() => onSort(value)}>
                {label}
              </MenuItem>
            ))}
          </Menu>
        ) : null}
      </div>
      <div css={switchStyle} role="group" aria-label="View">
        {(['list', 'grid'] as const).map(value => {
          const label = value === 'list' ? 'List view' : 'Grid view'
          const Icon = value === 'list' ? List : LayoutGrid
          return (
            <button key={value} type="button" aria-label={label} title={label} aria-pressed={value === mode} onClick={() => onMode(value)}>
              {value === mode ? <Check css={hideNarrow} size={15} aria-hidden /> : null}
              <Icon size={18} aria-hidden />
            </button>
          )
        })}
      </div>
      <IconButton icon={Info} size={20} label="Details" aria-pressed={details} onClick={onDetails} />
    </Toolbar>
  )
}

const filtersStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  height: 48px;
  padding: 0 20px;
  gap: 10px;

  ${NARROW} {
    gap: 6px;
    padding-inline: 12px;
  }
`

const chipStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 32px;
  padding: 0 10px 0 13px;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  svg { flex: none; }

  &:hover, &[aria-expanded='true'] {
    background: var(--hover-wash);
    color: var(--text);
  }

  &[data-set] {
    border-color: transparent;
    background: var(--accent-wash);
    color: var(--accent);
  }

  ${NARROW} {
    height: 36px;
    gap: 4px;
    padding: 0 7px 0 9px;
    font-size: 13px;
  }
`

/** Composable filters on the current place, including the current search and provider. */
export const FilterBar = ({ filters }: { filters: FileFilters }) => {
  const [location, navigate] = useLocation()
  const search = useSearch()
  const [menu, setMenu] = useState<{ key: keyof FileFilters, anchor: HTMLElement } | null>(null)
  const set = (key?: keyof FileFilters, value?: string) => {
    const next = new URLSearchParams(search)
    if (key && value) next.set(key, value)
    else if (key) next.delete(key)
    else {
      next.delete('type')
      next.delete('modified')
    }
    const searching = next.has('q')
    navigate(next.size ? `${location}?${next}` : location, searching ? { replace: true, state: history.state } : {})
  }
  const chip = (key: keyof FileFilters, label: string, value?: string) => (
    <button
      type="button"
      css={chipStyle}
      data-set={!!value || undefined}
      aria-haspopup="menu"
      aria-expanded={menu?.key === key}
      aria-label={value ? `${label}, ${value}` : label}
      onClick={event => setMenu(menu?.key === key ? null : { key, anchor: event.currentTarget })}
    >
      <span>{value ?? label}</span><ChevronDown size={16} aria-hidden />
    </button>
  )

  return (
    <div css={filtersStyle} role="group" aria-label="Filters">
      {chip('type', 'Type', filters.type && KINDS[filters.type])}
      {chip('modified', 'Modified', filters.modified && DATES[filters.modified])}
      {filters.type || filters.modified ? <IconButton icon={X} label="Clear filters" onClick={() => set()} /> : null}
      {menu ? (
        <Menu anchor={menu.anchor} label={menu.key === 'type' ? 'Type' : 'Modified'} onClose={() => setMenu(null)}>
          <MenuItem checked={!filters[menu.key]} onSelect={() => set(menu.key)}>
            {menu.key === 'type' ? 'All types' : 'Any time'}
          </MenuItem>
          {Object.entries(menu.key === 'type' ? KINDS : DATES).map(([value, label]) => (
            <MenuItem key={value} checked={value === filters[menu.key]} onSelect={() => set(menu.key, value)}>
              {menu.key === 'type' ? <FileIcon kind={value as FileKind} size={18} /> : null}
              {label}
            </MenuItem>
          ))}
        </Menu>
      ) : null}
    </div>
  )
}
