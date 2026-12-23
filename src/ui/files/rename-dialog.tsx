import type { Id, Node } from '../../domain/types'
import type { Row } from './listing'

import { crawledFileId, crawledFolderId } from '../../domain/crawl'
import { isFile } from '../../domain/types'
import { useSession } from '../context'
import { listedOf } from './listed'
import NameDialog from './name-dialog'

/** The part of a name before its extension, which is what a rename usually changes. */
export const stemLength = (node: Node): number => {
  const dot = node.name.lastIndexOf('.')
  return isFile(node) && dot > 0 ? dot : node.name.length
}

const RenameDialog = ({ row, onRenamed, onClose }: { row: Row, onRenamed: (from: Id, to: Id) => void, onClose: () => void }) => {
  const { actions, listed } = useSession()
  const { node, crawled } = row
  const rename = async (name: string) => {
    if (!crawled) return actions.rename(node.id, name)
    await listed.rename(listedOf([row]), name)
    const path = `${crawled.path.slice(0, crawled.path.lastIndexOf('/') + 1)}${name.trim()}`
    onRenamed(node.id, crawled.folder ? crawledFolderId(path) : crawledFileId(crawled.backendId, path))
  }
  return (
    <NameDialog
      title="Rename"
      submit="Rename"
      initial={node.name}
      selected={stemLength(node)}
      waitForSave={crawled !== undefined}
      onSave={name => (name.trim() === node.name ? Promise.resolve() : rename(name))}
      onClose={onClose}
    />
  )
}

export default RenameDialog
