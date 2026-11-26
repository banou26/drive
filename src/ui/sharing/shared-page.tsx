import type { Anchor } from '../shared/menu'
import type { Row, Sort } from '../files/listing'

import { css } from '@emotion/react'
import { useState } from 'react'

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
import { linkOf } from './share-link'
import { stopFailure, stopSharing } from './stopping'

const titleStyle = css`
  margin: 0;
  font-size: 14px;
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
  const [sort, setSort] = useState<Sort>({ key: 'date', dir: 'desc' })
  const rows = sharedRows(view, sort)
  const [selection, dispatch] = useSelection('shared')
  const [menu, setMenu] = useState<{ row: Row, anchor: Anchor } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const open = (row: Row) => viewer.open(row.node.id, filesOf(rows))

  const run = (work: Promise<unknown>, failure: (error: unknown) => string = messageOf) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice(failure(error)))
  }

  const copy = (row: Row) => {
    const link = linkOf(view, row.node.id)
    if (link) run(navigator.clipboard.writeText(link))
  }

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
        empty="Nothing is shared"
      />
      {menu ? (
        <Menu anchor={menu.anchor} label={menu.row.node.name} onClose={() => setMenu(null)}>
          <MenuItem onSelect={() => open(menu.row)}>Open</MenuItem>
          <MenuItem onSelect={() => copy(menu.row)}>Copy link</MenuItem>
          <MenuItem onSelect={() => run(session.download.file(menu.row.node.id))}>Download</MenuItem>
          <MenuItem onSelect={() => run(stopSharing(session, menu.row.node.id), stopFailure)}>Stop sharing</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default SharedPage
