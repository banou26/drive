import type { DragEvent } from 'react'
import type { Id } from '../../domain/types'

import { css } from '@emotion/react'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'wouter'

import { pathOf } from '../../domain/tree'
import { useLibrary } from '../context'
import { dropStyle } from './list-style'
import { carriesFiles } from './pick'

export const crumbsStyle = css`
  display: flex;
  align-items: center;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 14px;

  li {
    display: flex;
    align-items: center;
    min-width: 0;
  }

  li:last-of-type {
    flex: 0 1 auto;
  }

  svg {
    flex: none;
    color: var(--muted);
  }
`

export const crumbStyle = css`
  display: block;
  max-width: 240px;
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
    font-weight: 500;
  }
`

type Props = {
  folderId: Id | null
  crawledPath?: string | null
  providerFilter?: string | null
  onDrop: (target: Id | null, transfer: DataTransfer) => void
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

/** "Files" and each folder down to the open one. Every crumb is a link, and Drive folders accept dropped files. */
const Breadcrumb = ({ folderId, crawledPath = null, providerFilter, onDrop }: Props) => {
  const { view } = useLibrary()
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
      if (!carriesFiles(event.dataTransfer)) return
      event.preventDefault()
      setTarget(id)
    },
    onDragLeave: () => setTarget(undefined),
    onDrop: (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return
      event.preventDefault()
      setTarget(undefined)
      onDrop(id, event.dataTransfer)
    },
  })

  return (
    <nav aria-label="Folder path" css={{ minWidth: 0 }}>
      <ol css={crumbsStyle}>
        {crumbs.map((crumb, index) => (
          <li key={crumb.key}>
            {index > 0 ? <ChevronRight size={16} aria-hidden /> : null}
            <Link
              href={crumb.href}
              css={[crumbStyle, crumb.dropTarget !== undefined && target === crumb.dropTarget && dropStyle]}
              aria-current={crumb.current ? 'page' : undefined}
              {...handlers(crumb.dropTarget)}
            >
              {crumb.name}
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  )
}

export default Breadcrumb
