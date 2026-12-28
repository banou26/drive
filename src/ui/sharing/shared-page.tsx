import type { Anchor } from '../shared/menu'
import type { Row, Sort } from '../files/listing'

import { css } from '@emotion/react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useLibrary, useSession } from '../context'
import FileList from '../files/file-list'
import { sharedRows } from '../files/listing'
import Toolbar from '../files/toolbar'
import { useSelection } from '../files/use-selection'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { messageOf } from '../shared/message'
import { filesOf } from '../viewer/sequence'
import { useViewer } from '../viewer/use-viewer'
import Viewer from '../viewer/viewer'
import { endFailure, endLink } from './links'
import { linkOf } from './share-link'
import { sendToSocial } from './social-share'
import { stopFailure, stopSharing } from './stopping'

const titleStyle = css`
  margin: 0;
  font-size: 22px;
  font-weight: 500;
`

const noticeStyle = css`
  flex: none;
  margin: 0;
  padding: 0 16px 8px;
  color: var(--danger);
  font-size: 13px;
`

const SharedPage = () => {
  const session = useSession()
  const { view } = useLibrary()
  const viewer = useViewer()
  const [, navigate] = useLocation()
  const [sort, setSort] = useState<Sort>({ key: 'date', dir: 'desc' })
  const rows = sharedRows(view, sort)
  const [selection, dispatch] = useSelection('shared')
  const [menu, setMenu] = useState<{ row: Row, anchor: Anchor } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const open = ({ node, link }: Row) => {
    if (!link) viewer.open(node.id)
    else navigate(link.kind === 'folder' ? `/files/${link.target}` : `/albums/${link.target}`)
  }

  const run = (work: Promise<unknown>, failure: (error: unknown) => string = messageOf) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice(failure(error)))
  }

  const copy = (row: Row) => {
    const link = row.link ? session.shares.url(row.link) : linkOf(view, row.node.id)
    if (link) run(navigator.clipboard.writeText(link))
  }

  const shareSocial = (row: Row) => {
    const link = row.link ? session.shares.url(row.link) : linkOf(view, row.node.id)
    if (!link) return
    setNotice(null)
    sendToSocial(link, row.node.name, ({ error }) => {
      if (error) setNotice(error)
    }, session.shares.social)
  }

  const stop = ({ node, link }: Row) =>
    (link ? run(endLink(session, link.id), endFailure) : run(stopSharing(session, node.id), stopFailure))

  return (
    <>
      <Toolbar>
        <h1 css={titleStyle}>Shared</h1>
      </Toolbar>
      {notice ? <p role="alert" css={noticeStyle}>{notice}</p> : null}
      <FileList
        label="Shared"
        rows={rows}
        sort={sort}
        onSort={setSort}
        dateLabel="Shared"
        selection={selection}
        dispatch={dispatch}
        onOpen={open}
        onMenu={(row, anchor) => setMenu({ row, anchor })}
        onRetry={stop}
        empty="Nothing is shared"
      />
      <Viewer viewer={viewer} sequence={() => filesOf(rows)} />
      {menu ? (
        <Menu anchor={menu.anchor} label={menu.row.node.name} onClose={() => setMenu(null)}>
          <MenuItem onSelect={() => open(menu.row)}>Open</MenuItem>
          <MenuItem onSelect={() => copy(menu.row)}>Copy link</MenuItem>
          {menu.row.link?.ending ? null : <MenuItem onSelect={() => shareSocial(menu.row)}>Send to Social</MenuItem>}
          {menu.row.link ? null : <MenuItem onSelect={() => run(session.download.file(menu.row.node.id))}>Download</MenuItem>}
          <MenuItem onSelect={() => stop(menu.row)}>Stop sharing</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default SharedPage
