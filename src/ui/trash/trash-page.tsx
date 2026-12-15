import type { Id } from '../../domain/types'
import type { Sort } from '../files/listing'

import { css } from '@emotion/react'
import { useState } from 'react'

import { useLibrary, useSession } from '../context'
import FileList from '../files/file-list'
import { trashRows } from '../files/listing'
import SelectionBar from '../files/selection-bar'
import Toolbar from '../files/toolbar'
import { useSelection } from '../files/use-selection'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import { messageOf } from '../shared/message'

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

export const forGood = (count: number) => `${count} ${count === 1 ? 'item' : 'items'} will be deleted for good.`

type Confirm = { ids: readonly Id[] } | 'all'

const TrashPage = () => {
  const session = useSession()
  const { view } = useLibrary()
  const [sort, setSort] = useState<Sort>({ key: 'date', dir: 'desc' })
  const rows = trashRows(view, sort)
  const [selection, dispatch] = useSelection('trash')
  const chosen = rows.filter(row => selection.selected.has(row.node.id))
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const restore = () => {
    setNotice(null)
    dispatch({ type: 'clear' })
    session.actions.restore(chosen.map(row => row.node.id)).catch((error: unknown) => setNotice(messageOf(error)))
  }

  const purge = async (ids: readonly Id[] | 'all') => {
    dispatch({ type: 'clear' })
    await (ids === 'all' ? session.emptyTrash() : session.purge(ids))
    await session.quota.refresh().catch(() => {})
  }

  return (
    <>
      {chosen.length > 0 ? (
        <SelectionBar
          extra={css`margin-block: 6px;`}
          count={chosen.length}
          onClear={() => dispatch({ type: 'clear' })}
          actions={[
            { label: 'Restore', run: restore },
            { label: 'Delete forever', run: () => setConfirm({ ids: chosen.map(row => row.node.id) }) },
          ]}
        />
      ) : (
        <Toolbar>
          <h1 css={titleStyle}>Trash</h1>
          <Button css={{ marginLeft: 'auto' }} disabled={rows.length === 0} onClick={() => setConfirm('all')}>Empty trash</Button>
        </Toolbar>
      )}
      {notice ? <p role="alert" css={noticeStyle}>{notice}</p> : null}
      <FileList
        label="Trash"
        rows={rows}
        sort={sort}
        onSort={setSort}
        dateLabel="Deleted"
        selection={selection}
        dispatch={dispatch}
        onDelete={() => setConfirm({ ids: chosen.map(row => row.node.id) })}
        empty="Trash is empty"
      />
      {confirm ? (
        <ConfirmDialog
          title={confirm === 'all' ? 'Empty trash' : 'Delete forever'}
          sentence={confirm === 'all' ? 'Everything in the trash will be deleted for good.' : forGood(confirm.ids.length)}
          confirm={confirm === 'all' ? 'Empty trash' : 'Delete forever'}
          onConfirm={() => purge(confirm === 'all' ? 'all' : confirm.ids)}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </>
  )
}

export default TrashPage
