import type { FolderState, FolderView } from '../../app/folders'
import type { FolderAction } from './describe'

import { showDirectoryPicker } from '@banou/ponyfill'
import { EllipsisVertical } from 'lucide-react'
import { useState } from 'react'

import { useSession } from '../context'
import Button from '../shared/button'
import ConfirmDialog from '../shared/confirm-dialog'
import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { messageOf } from '../shared/message'
import { cancelled } from '../shared/picker'
import { describeFolder, FOLDER_DETAILS } from './describe'
import SkippedDialog from './skipped-dialog'
import { lineStyle, mainStyle, nameStyle, rowStyle } from './storage-row'

/** A folder on this device that is kept like Drive: how it stands, and what a person can do about it. */
const FolderRow = ({ folder }: { folder: FolderView }) => {
  const { folders } = useSession()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [isRemoving, setIsRemoving] = useState(false)
  const [shown, setShown] = useState<FolderState['skipped'] | null>(null)
  const { id, name } = folder
  const { state, actions } = describeFolder(folder)

  const run = (work: Promise<unknown>) => {
    setNote(null)
    work.catch((error: unknown) => {
      if (!cancelled(error)) setNote(messageOf(error))
    })
  }
  const act: Record<FolderAction, () => void> = {
    'Allow access': () => run(folders.allow(id)),
    'Choose folder': () => run(showDirectoryPicker({ mode: 'readwrite' }).then(handle => folders.use(id, handle))),
    'Use this one': () => run(folders.use(id)),
    'Try again': () => run(folders.allow(id)),
    'Show': () => setShown(folder.skipped),
  }

  return (
    <li css={rowStyle} aria-label={name}>
      <div css={mainStyle}>
        <div css={nameStyle}>
          <strong>{name}</strong>
          <span>{FOLDER_DETAILS}</span>
        </div>
        <div css={lineStyle}>
          {state ? <span>{state}</span> : null}
          {actions.map(action => <Button key={action} onClick={act[action]}>{action}</Button>)}
        </div>
        {note ? <div css={lineStyle} role="status">{note}</div> : null}
      </div>
      <IconButton icon={EllipsisVertical} label="More" aria-haspopup="menu" onClick={event => setAnchor(event.currentTarget)} />
      {anchor ? (
        <Menu anchor={anchor} label={name} onClose={() => setAnchor(null)}>
          <MenuItem onSelect={() => setIsRemoving(true)}>Remove</MenuItem>
        </Menu>
      ) : null}
      {shown ? <SkippedDialog skipped={shown} onClose={() => setShown(null)} /> : null}
      {isRemoving ? (
        <ConfirmDialog
          title="Remove folder"
          sentence="This folder will no longer be synced. All files stay, here and in Drive."
          confirm="Remove"
          onConfirm={() => folders.remove(id)}
          onClose={() => setIsRemoving(false)}
        />
      ) : null}
    </li>
  )
}

export default FolderRow
