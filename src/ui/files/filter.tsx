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
  border-radius: 20px;

  a {
    display: flex;
    align-items: center;
    height: 30px;
    padding: 0 13px;
    border-radius: 18px;
    color: var(--muted);
    font-size: 13px;
    transition: background 120ms;
  }

  a:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  a[aria-current='page'] {
    background: var(--selected);
    color: var(--text);
    font-weight: 500;
  }
`

export type FilterLink = [value: string, label: string, href: string]

/** A group of links with a single active filter, if any. */
const FilterLinks = ({ current, links }: { current: string | null, links: readonly FilterLink[] }) => (
  <nav css={style} aria-label="Filter">
    {links.map(([value, label, href]) => (
      <Link key={value} href={href} aria-current={current === value ? 'page' : undefined}>{label}</Link>
    ))}
  </nav>
)

export default FilterLinks
