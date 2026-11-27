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

type Props = { folderId: Id | null, onDrop: (target: Id | null, transfer: DataTransfer) => void }

/** "Files" and each folder down to the open one. Every crumb is a link, and a drop target for files. */
const Breadcrumb = ({ folderId, onDrop }: Props) => {
  const { view } = useLibrary()
  const [target, setTarget] = useState<Id | null | undefined>(undefined)
  const crumbs = [{ id: null, name: 'Files' }, ...(folderId === null ? [] : pathOf(view, folderId))]

  const handlers = (id: Id | null) => ({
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
          <li key={crumb.id ?? ''}>
            {index > 0 ? <ChevronRight size={16} aria-hidden /> : null}
            <Link
              href={crumb.id === null ? '/files' : `/files/${crumb.id}`}
              css={[crumbStyle, target === crumb.id && dropStyle]}
              aria-current={crumb.id === folderId ? 'page' : undefined}
              {...handlers(crumb.id)}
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
