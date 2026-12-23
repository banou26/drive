import type { DragEvent } from 'react'
import type { Id } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { FileDrag } from './file-drag'
import type { Row } from './listing'

import { css } from '@emotion/react'
import { ChevronDown, ChevronRight, Ellipsis, Folder } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'wouter'

import { pathOf } from '../../domain/tree'
import { useLibrary } from '../context'
import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { dropStyle } from './list-style'
import { shownFolder } from './listed'

export const crumbsStyle = css`
  display: flex;
  align-items: center;
  min-width: 0;
  margin: 0 0 0 -8px;
  padding: 0;
  list-style: none;
  font-size: 20px;
  font-weight: 400;
  letter-spacing: -0.3px;

  @media (max-width: 719px) {
    font-size: 17px;
  }

  li {
    display: flex;
    align-items: center;
    min-width: 0;
  }

  li:not(:last-of-type) {
    flex-shrink: 3;
    max-width: 28%;
  }

  li[data-parents] {
    flex: none;
  }

  @media (max-width: 359px) {
    li[data-parents] + li > svg { display: none; }
  }

  svg {
    flex: none;
    color: var(--muted);
  }
`

export const crumbStyle = css`
  display: block;
  min-width: 0;
  max-width: 340px;
  padding: 4px 8px;
  overflow: hidden;
  border-radius: 6px;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover {
    background: var(--hover-wash);
    color: var(--text);
  }

  &[aria-current='page'] {
    color: var(--text);
    font-size: 22px;
    font-weight: 500;

    @media (max-width: 719px) {
      font-size: 19px;
    }
  }
`

type Props = {
  folderId: Id | null
  crawledPath?: string | null
  providerFilter?: string | null
  drag: FileDrag
  onMenu: (row: Row, anchor: Anchor) => void
}

type Crumb = {
  key: string
  name: string
  href: string
  dropTarget?: Id | null
  current: boolean
}

const withProvider = (href: string, providerFilter?: string | null) => {
  if (!providerFilter) return href
  const sep = href.includes('?') ? '&' : '?'
  return `${href}${sep}provider=${encodeURIComponent(providerFilter)}`
}

/** "Files" and each folder down to the open one. Every crumb is a link, and files can be dropped on it. */
const Breadcrumb = ({ folderId, crawledPath = null, providerFilter, drag, onMenu }: Props) => {
  const { view } = useLibrary()
  const [, navigate] = useLocation()
  const ref = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(0)
  const [parents, setParents] = useState<HTMLElement | null>(null)
  const current = folderId ? view.nodes.get(folderId) : null
  useLayoutEffect(() => {
    const nav = ref.current
    if (!nav) return
    const observer = new ResizeObserver(() => setWidth(nav.clientWidth))
    observer.observe(nav)
    return () => observer.disconnect()
  }, [])
  const [target, setTarget] = useState<Id | null | undefined>(undefined)

  const crumbs: Crumb[] = crawledPath !== null
    ? [
        { key: 'root', name: 'Files', href: withProvider('/files', providerFilter), dropTarget: null, current: false },
        ...crawledPath.split('/').filter(Boolean).map((segment, index, all) => {
          const subpath = all.slice(0, index + 1).join('/')
          return {
            key: `crawl:${subpath}`,
            name: segment,
            href: withProvider(`/files?path=${encodeURIComponent(subpath)}`, providerFilter),
            dropTarget: shownFolder(view, subpath),
            current: index === all.length - 1,
          }
        }),
      ]
    : [
        { key: 'root', name: 'Files', href: withProvider('/files', providerFilter), dropTarget: null, current: folderId === null },
        ...(folderId === null ? [] : pathOf(view, folderId)).map(node => ({
          key: node.id,
          name: node.name,
          href: withProvider(`/files/${node.id}`, providerFilter),
          dropTarget: node.id,
          current: node.id === folderId,
        })),
      ]

  const handlers = (id: Id | null | undefined) => (id === undefined ? {} : {
    onDragOver: (event: DragEvent) => {
      if (!drag.accepts(id, event.dataTransfer)) return
      event.preventDefault()
      setTarget(id)
    },
    onDragLeave: () => setTarget(undefined),
    onDrop: (event: DragEvent) => {
      if (!drag.accepts(id, event.dataTransfer)) return
      event.preventDefault()
      setTarget(undefined)
      drag.drop(id, event.dataTransfer)
    },
  })

  const limit = width > 690 ? 4 : width > 460 ? 3 : width > 295 || (width >= 190 && crumbs.length === 2) ? 2 : 1
  const hidden = crumbs.slice(0, Math.max(0, crumbs.length - limit))
  return (
    <nav ref={ref} aria-label="Folder path" css={{ width: '100%', minWidth: 0 }}>
      <ol css={crumbsStyle}>
        {hidden.length ? (
          <li data-parents>
            <IconButton
              icon={Ellipsis}
              label="Parent folders"
              aria-haspopup="menu"
              aria-expanded={parents !== null}
              onClick={event => setParents(parents ? null : event.currentTarget)}
            />
            {parents ? (
              <Menu anchor={parents} label="Parent folders" onClose={() => setParents(null)}>
                {hidden.map(crumb => (
                  <MenuItem key={crumb.key} onSelect={() => navigate(crumb.href)}>
                    <Folder size={16} aria-hidden />
                    <span css={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={crumb.name}>{crumb.name}</span>
                  </MenuItem>
                ))}
              </Menu>
            ) : null}
          </li>
        ) : null}
        {crumbs.slice(hidden.length).map((crumb, index) => (
          <li key={crumb.key}>
            {hidden.length || index > 0 ? <ChevronRight size={16} aria-hidden /> : null}
            <Link
              href={crumb.href}
              title={crumb.name}
              css={[crumbStyle, crumb.dropTarget !== undefined && target === crumb.dropTarget && dropStyle]}
              aria-current={crumb.current ? 'page' : undefined}
              {...handlers(crumb.dropTarget)}
            >
              {crumb.name}
            </Link>
            {crumb.current && current ? (
              <IconButton
                icon={ChevronDown}
                label="Folder actions"
                aria-haspopup="menu"
                onClick={event => onMenu({ node: current, date: current.createdAt, size: null }, event.currentTarget)}
              />
            ) : null}
          </li>
        ))}
      </ol>
    </nav>
  )
}

export default Breadcrumb
