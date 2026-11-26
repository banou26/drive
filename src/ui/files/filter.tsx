import { css } from '@emotion/react'
import { Link } from 'wouter'

export type Filter = 'all' | 'starred' | 'recent'

export const filterOf = (value: string | null): Filter => (value === 'starred' || value === 'recent' ? value : 'all')

const style = css`
  display: flex;
  flex: none;
  margin-left: auto;
  padding: 2px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;

  a {
    display: flex;
    align-items: center;
    height: 26px;
    padding: 0 10px;
    border-radius: 4px;
    color: var(--muted);
    font-size: 13px;
    transition: background 120ms;
  }

  a:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  a[aria-current='page'] {
    background: var(--accent-wash);
    color: var(--accent);
  }
`

export type FilterLink = [value: string, label: string, href: string]

const FILTERS: FilterLink[] = [
  ['all', 'All', '/files'],
  ['starred', 'Starred', '/files?filter=starred'],
  ['recent', 'Recent', '/files?filter=recent'],
]

/** All, Starred or Recent by default; none is current while a search is open. */
const FilterLinks = ({ current, links = FILTERS }: { current: string | null, links?: readonly FilterLink[] }) => (
  <nav css={style} aria-label="Filter">
    {links.map(([value, label, href]) => (
      <Link key={value} href={href} aria-current={current === value ? 'page' : undefined}>{label}</Link>
    ))}
  </nav>
)

export default FilterLinks
