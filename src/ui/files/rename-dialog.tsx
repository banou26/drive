import type { Node } from '../../domain/types'

import { isFile } from '../../domain/types'
import { useSession } from '../context'
import NameDialog from './name-dialog'

/** The part of a name before its extension, which is what a rename usually changes. */
export const stemLength = (node: Node): number => {
  const dot = node.name.lastIndexOf('.')
  return isFile(node) && dot > 0 ? dot : node.name.length
}

const RenameDialog = ({ node, onClose }: { node: Node, onClose: () => void }) => {
  const { actions } = useSession()
  return (
    <NameDialog
      title="Rename"
      submit="Rename"
      initial={node.name}
      selected={stemLength(node)}
      onSave={name => (name.trim() === node.name ? Promise.resolve() : actions.rename(node.id, name))}
      onClose={onClose}
    />
  )
}

export default RenameDialog
