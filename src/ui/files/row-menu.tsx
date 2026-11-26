import type { Anchor } from '../shared/menu'
import type { Row } from './listing'

import { isFile } from '../../domain/types'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'

export type RowCommands = {
  open: (row: Row) => void
  download: (rows: readonly Row[]) => void
  rename: (row: Row) => void
  share: (row: Row) => void
  move: (rows: readonly Row[]) => void
  star: (rows: readonly Row[], starred: boolean) => void
  trash: (rows: readonly Row[]) => void
}

type Props = { row: Row, anchor: Anchor, commands: RowCommands, onClose: () => void }

const RowMenu = ({ row, anchor, commands, onClose }: Props) => (
  <Menu anchor={anchor} label={row.node.name} onClose={onClose}>
    <MenuItem onSelect={() => commands.open(row)}>Open</MenuItem>
    <MenuItem onSelect={() => commands.download([row])}>Download</MenuItem>
    {isFile(row.node) ? <MenuItem onSelect={() => commands.share(row)}>Share</MenuItem> : null}
    <MenuItem onSelect={() => commands.rename(row)}>Rename</MenuItem>
    <MenuItem onSelect={() => commands.move([row])}>Move</MenuItem>
    <MenuItem onSelect={() => commands.star([row], !row.node.starred)}>{row.node.starred ? 'Unstar' : 'Star'}</MenuItem>
    <MenuItem onSelect={() => commands.trash([row])}>Move to trash</MenuItem>
  </Menu>
)

export default RowMenu
