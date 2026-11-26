import type { Content, FileNode } from '../../domain/types'

import { css } from '@emotion/react'
import { Link } from 'wouter'

import { useLibrary } from '../context'
import { NARROW } from '../shell/top-bar-style'
import { infoRows } from './info'

const style = css`
  flex: none;
  width: 360px;
  padding: 16px 20px;
  overflow-y: auto;
  border-left: 1px solid var(--border);
  background: var(--surface);
  font-size: 14px;

  ${NARROW} {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    z-index: 1;
    width: auto;
    max-height: 60%;
    border-top: 1px solid var(--border);
    border-left: 0;
  }

  ul {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    overflow-wrap: anywhere;
  }

  li:first-of-type {
    font-size: 16px;
    font-weight: 500;
  }

  a {
    color: var(--accent);
  }

  a:hover {
    text-decoration: underline;
  }
`

const linksStyle = css`
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
`

/** What is known about one file. A link leaves the viewer for the place it names. */
const InfoPanel = ({ node, content }: { node: FileNode, content: Content }) => {
  const { view } = useLibrary()
  return (
    <aside css={style} aria-label="Info">
      <ul>
        {infoRows(node, content, view).map(row => (
          <li key={row.key} data-info={row.key}>
            {'text' in row ? row.text : (
              <span css={linksStyle}>
                {row.links.map(link => <Link key={link.href} href={link.href} replace>{link.text}</Link>)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </aside>
  )
}

export default InfoPanel
