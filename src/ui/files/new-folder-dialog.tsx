import type { Id } from '../../domain/types'

import { useSession } from '../context'
import NameDialog from './name-dialog'

type Props = { parentId: Id | null, onClose: () => void, onCreated?: (id: Id) => void }

const NewFolderDialog = ({ parentId, onClose, onCreated }: Props) => {
  const { actions } = useSession()
  return (
    <NameDialog
      title="New folder"
      submit="Create"
      initial=""
      selected={0}
      waitForSave={!!onCreated}
      onSave={name => actions.createFolder(parentId, name).then(onCreated)}
      onClose={onClose}
    />
  )
}

export default NewFolderDialog
