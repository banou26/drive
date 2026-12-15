import type { Row } from './listing'

import { css } from '@emotion/react'
import { FolderOpen, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { isFile } from '../../domain/types'
import { useLibrary } from '../context'
import { sliceKey, useLibraryThumbs, useThumb } from '../photos/use-thumb'
import Button from '../shared/button'
import Dialog, { dialogActions } from '../shared/dialog'
import { formatSize, itemsText } from '../shared/format'
import IconButton from '../shared/icon-button'
import FileIcon from './file-icon'
import { kindFor } from './kinds'
import { unifiedLocationOf } from './unified'

const style = css`
  flex: none;
  width: 294px;
  padding: 14px 20px;
  overflow-y: auto;
  border-left: 1px solid var(--border);

  h2 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 16px;
    font-size: 18px;
    font-weight: 500;
  }
`

const summaryStyle = css`
  font-size: 14px;
  overflow-wrap: anywhere;

  h3 {
    margin: 14px 0 18px;
    font-size: 17px;
    font-weight: 500;
  }

  dt {
    margin: 16px 0 3px;
    color: var(--muted);
    font-size: 13px;
  }

  dd { margin: 0; }
`

const pictureStyle = css`
  display: grid;
  height: 156px;
  place-items: center;
  overflow: hidden;
  border-radius: 12px;
  background: var(--bg);
  color: var(--muted);

  img {
    width: 100%;
    height: 156px;
    object-fit: contain;
  }
`

const locateStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  text-align: left;
  cursor: pointer;

  svg { flex: none; }
  &:hover { text-decoration: underline; }
`

type Props = {
  title: string
  rows: readonly Row[]
  chosen: readonly Row[]
  onClose: () => void
  onLocate: (row: Row) => void
}

const date = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const Item = ({ row, locate }: { row: Row, locate: () => void }) => {
  const { view } = useLibrary()
  const { node, providers } = row
  const content = isFile(node) ? view.contents.get(node.contentId) : null
  const thumb = useThumb(content?.thumbs ? sliceKey(content.thumbs.grid) : undefined, useLibraryThumbs())
  const media = content?.media
  return (
    <>
      <div css={pictureStyle}>
        {thumb ? <img src={thumb} alt="" /> : <FileIcon kind={kindFor(row)} size={64} />}
      </div>
      <h3>{node.name}</h3>
      <dl>
        <dt>Location</dt>
        <dd>
          <button type="button" css={locateStyle} onClick={locate} title="Show in folder">
            <FolderOpen size={17} aria-hidden />{unifiedLocationOf(view, row)}
          </button>
        </dd>
        {row.size === null ? null : <><dt>Size</dt><dd>{formatSize(row.size)}</dd></>}
        {media?.width && media.height ? <><dt>Dimensions</dt><dd>{media.width} × {media.height}</dd></> : null}
        {isFile(node) ? <><dt>Modified</dt><dd>{date(row.date)}</dd></> : null}
        {row.crawled ? null : <><dt>{isFile(node) ? 'Added' : 'Created'}</dt><dd>{date(node.createdAt)}</dd></>}
        {providers?.length ? <><dt>Stored in</dt><dd>{providers.map(provider => provider.name).join(', ')}</dd></> : null}
      </dl>
    </>
  )
}

const Summary = ({ title, rows }: { title: string, rows: readonly Row[] }) => {
  const folders = rows.reduce((count, row) => count + Number(!isFile(row.node)), 0)
  const size = rows.reduce((total, row) => total + (row.size ?? 0), 0)
  return (
    <>
      <h3>{title}</h3>
      <dl>
        <dt>Folders</dt><dd>{folders}</dd>
        <dt>Files</dt><dd>{rows.length - folders}</dd>
        <dt>Size of listed files</dt><dd>{formatSize(size)}</dd>
      </dl>
    </>
  )
}

/** Follows the selection on wide screens. A modal keeps the file list usable on smaller screens. */
const Details = ({ title, rows, chosen, onClose, onLocate }: Props) => {
  const [narrow] = useState(() => matchMedia('(max-width: 1139px)'))
  const [modal, setModal] = useState(narrow.matches)
  useEffect(() => {
    const change = () => setModal(narrow.matches)
    narrow.addEventListener('change', change)
    return () => narrow.removeEventListener('change', change)
  }, [narrow])
  const row = chosen.length === 1 ? chosen[0] : undefined
  const body = (
    <div css={summaryStyle}>
      {row ? (
        <Item key={row.node.id} row={row} locate={() => {
          if (modal) onClose()
          onLocate(row)
        }} />
      ) : <Summary title={chosen.length ? `${itemsText(chosen.length)} selected` : title} rows={chosen.length ? chosen : rows} />}
    </div>
  )
  return modal ? (
    <Dialog title="Details" onClose={onClose}>
      {body}
      <div css={dialogActions}><Button kind="primary" onClick={onClose}>Done</Button></div>
    </Dialog>
  ) : (
    <aside aria-label="Details" css={style}>
      <h2>Details<IconButton icon={X} label="Close details" onClick={onClose} /></h2>
      {body}
    </aside>
  )
}

export default Details
