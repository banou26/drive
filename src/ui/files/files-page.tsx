import type { Id, Node } from '../../domain/types'
import type { Anchor } from '../shared/menu'
import type { Row, Sort } from './listing'
import type { RowCommands } from './row-menu'

import { css } from '@emotion/react'
import { useState } from 'react'
import { useLocation, useSearch } from 'wouter'

import { isFile } from '../../domain/types'
import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import { messageOf } from '../shared/message'
import LinkDialog from '../sharing/link-dialog'
import ShareDialog from '../sharing/share-dialog'
import { filesOf } from '../viewer/sequence'
import { useViewer } from '../viewer/use-viewer'
import Breadcrumb from './breadcrumb'
import FileList from './file-list'
import FilterLinks, { filterOf } from './filter'
import { folderRows, locationOf, recentRows, searchRows, starredRows } from './listing'
import MoveDialog from './move-dialog'
import { dropped, pickFiles } from './pick'
import RenameDialog from './rename-dialog'
import RowMenu from './row-menu'
import SelectionBar from './selection-bar'
import Toolbar from './toolbar'
import { useSelection } from './use-selection'

const noticeStyle = css`
  flex: none;
  margin: 0;
  padding: 0 16px 8px;
  color: var(--danger);
  font-size: 13px;
`

type Open = { rename: Node } | { move: readonly Id[] } | { share: Id } | { link: Id }

const idsOf = (rows: readonly Row[]) => rows.map(row => row.node.id)

const FilesPage = ({ folderId }: { folderId: Id | null }) => {
  const session = useSession()
  const { view } = useLibrary()
  const [, navigate] = useLocation()
  const viewer = useViewer()
  const params = new URLSearchParams(useSearch())
  const query = (params.get('q') ?? '').trim()
  const filter = filterOf(params.get('filter'))
  const mode = query === '' ? filter : 'search'
  const [chosenSort, setSort] = useState<Sort | null>(null)
  const sort: Sort = chosenSort ?? (mode === 'recent' ? { key: 'date', dir: 'desc' } : { key: 'name', dir: 'asc' })
  const rows = mode === 'search'
    ? searchRows(view, query, sort)
    : mode === 'starred' ? starredRows(view, sort) : mode === 'recent' ? recentRows(view, sort) : folderRows(view, folderId, sort)
  const place = `${folderId ?? ''}:${mode}:${query}`
  const [selection, dispatch] = useSelection(place)
  const chosen = rows.filter(row => selection.selected.has(row.node.id))
  const [notice, setNotice] = useState<{ place: string, text: string } | null>(null)
  const [open, setOpen] = useState<Open | null>(null)
  const [menu, setMenu] = useState<{ row: Row, anchor: Anchor } | null>(null)

  const run = (work: Promise<unknown>) => {
    setNotice(null)
    work.catch((error: unknown) => setNotice({ place, text: messageOf(error) }))
  }

  const commands: RowCommands = {
    open: row => (isFile(row.node) ? viewer.open(row.node.id, filesOf(rows)) : navigate(`/files/${row.node.id}`)),
    download: picked => run(session.download.selection(idsOf(picked))),
    rename: row => setOpen({ rename: row.node }),
    share: row => setOpen(isFile(row.node) ? { share: row.node.id } : { link: row.node.id }),
    move: picked => setOpen({ move: idsOf(picked) }),
    star: (picked, starred) => run(session.actions.star(idsOf(picked), starred)),
    trash: picked => {
      dispatch({ type: 'clear' })
      run(session.actions.trash(idsOf(picked)))
    },
  }

  const upload = (target: Id | null, transfer: DataTransfer) =>
    run(dropped(transfer).then(picked => session.uploads.add(picked, target ?? folderId)))

  const allStarred = chosen.length > 0 && chosen.every(row => row.node.starred)
  const single = chosen.length === 1 ? chosen[0] : undefined

  return (
    <>
      {chosen.length > 0 ? (
        <SelectionBar
          count={chosen.length}
          onClear={() => dispatch({ type: 'clear' })}
          actions={[
            { label: 'Download', run: () => commands.download(chosen) },
            ...(single ? [{ label: 'Share', run: () => commands.share(single) }] : []),
            { label: 'Move', run: () => commands.move(chosen) },
            { label: allStarred ? 'Unstar' : 'Star', run: () => commands.star(chosen, !allStarred) },
            { label: 'Move to trash', run: () => commands.trash(chosen) },
          ]}
        />
      ) : (
        <Toolbar>
          {mode === 'all' ? <Breadcrumb folderId={folderId} onDrop={upload} /> : null}
          <FilterLinks current={mode === 'search' ? null : filter} />
        </Toolbar>
      )}
      {notice?.place === place ? <p role="alert" css={noticeStyle}>{notice.text}</p> : null}
      <FileList
        label="Files"
        rows={rows}
        sort={sort}
        onSort={setSort}
        dateLabel="Modified"
        location={mode === 'all' ? undefined : row => locationOf(view, row.node.id)}
        selection={selection}
        dispatch={dispatch}
        onOpen={commands.open}
        onMenu={(row, anchor) => setMenu({ row, anchor })}
        onStar={row => commands.star([row], !row.node.starred)}
        onDelete={() => commands.trash(chosen)}
        onRename={active => commands.rename(chosen.length === 1 && chosen[0] ? chosen[0] : active)}
        onDrop={upload}
        empty={mode === 'all' ? (
          <>
            This folder is empty
            <Button
              onClick={() => run(pickFiles().then(picked => (picked.length > 0 ? session.uploads.add(picked, folderId) : undefined)))}
            >
              Upload files
            </Button>
          </>
        ) : 'Nothing found'}
      />
      {menu ? <RowMenu row={menu.row} anchor={menu.anchor} commands={commands} onClose={() => setMenu(null)} /> : null}
      {open && 'rename' in open ? <RenameDialog node={open.rename} onClose={() => setOpen(null)} /> : null}
      {open && 'move' in open ? <MoveDialog ids={open.move} onClose={() => setOpen(null)} /> : null}
      {open && 'share' in open ? <ShareDialog id={open.share} onClose={() => setOpen(null)} /> : null}
      {open && 'link' in open ? <LinkDialog kind="folder" target={open.link} onClose={() => setOpen(null)} /> : null}
    </>
  )
}

export default FilesPage
