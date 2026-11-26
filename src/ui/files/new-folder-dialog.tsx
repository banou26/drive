import type { Id } from '../../domain/types'

import { useSession } from '../context'
import NameDialog from './name-dialog'

const NewFolderDialog = ({ parentId, onClose }: { parentId: Id | null, onClose: () => void }) => {
  const { actions } = useSession()
  return (
    <NameDialog
      title="New folder"
      submit="Create"
      initial=""
      selected={0}
      onSave={name => actions.createFolder(parentId, name)}
      onClose={onClose}
    />
  )
}

export default NewFolderDialog
