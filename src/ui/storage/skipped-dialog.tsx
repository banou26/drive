import type { FolderState } from '../../app/folders'

import { css } from '@emotion/react'

import Button from '../shared/button'
import Dialog, { dialogActions } from '../shared/dialog'
import { SKIPPED_LINES } from './describe'

const listStyle = css`
  display: grid;
  gap: 12px;
  margin: 0;
  padding: 0;
  font-size: 14px;
  list-style: none;
  overflow-wrap: anywhere;

  span {
    display: block;
    color: var(--muted);
    font-size: 13px;
  }
`

type Props = { skipped: FolderState['skipped'], onClose: () => void }

/** The files and folders that are not the same in Drive and in a folder on this device. */
const SkippedDialog = ({ skipped: { count, first }, onClose }: Props) => (
  <Dialog title="Not synced" onClose={onClose}>
    <ul css={listStyle}>
      {first.map(({ path, why }) => <li key={path}>{path}<span>{SKIPPED_LINES[why]}</span></li>)}
      {count > first.length ? <li>{`And ${count - first.length} more`}</li> : null}
    </ul>
    <div css={dialogActions}><Button kind="primary" onClick={onClose}>Done</Button></div>
  </Dialog>
)

export default SkippedDialog
