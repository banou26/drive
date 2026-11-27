import type { SerializedStyles } from '@emotion/react'

import { css } from '@emotion/react'
import { X } from 'lucide-react'
import { useState } from 'react'

import Button from '../shared/button'
import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { hideNarrow, showNarrow } from '../shell/top-bar-style'
import { toolbarStyle } from './toolbar'

const countStyle = css`
  margin-right: 8px;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const actionsStyle = css`
  display: flex;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
`

/** One thing the selection can have done to it. */
export type BarAction = { label: string, run: () => void, disabled?: boolean }

type Props = { count: number, onClear: () => void, extra?: SerializedStyles, actions: readonly BarAction[] }

/** Takes the place of the toolbar while rows are selected. On a phone its actions sit behind one "Actions" menu, at the same height. */
const SelectionBar = ({ count, onClear, extra, actions }: Props) => {
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  return (
    <div css={[toolbarStyle, extra]} role="toolbar" aria-label="Selection">
      <span css={countStyle}>{`${count} selected`}</span>
      <div css={[actionsStyle, hideNarrow]}>
        {actions.map(action => <Button key={action.label} kind="quiet" disabled={action.disabled} onClick={action.run}>{action.label}</Button>)}
      </div>
      <span css={showNarrow}>
        <Button kind="quiet" aria-haspopup="menu" aria-expanded={menu !== null} onClick={event => setMenu(event.currentTarget)}>Actions</Button>
      </span>
      <span css={{ marginLeft: 'auto' }}>
        <IconButton icon={X} label="Clear selection" onClick={onClear} />
      </span>
      {menu ? (
        <Menu anchor={menu} label="Actions" onClose={() => setMenu(null)}>
          {actions.map(action => <MenuItem key={action.label} disabled={action.disabled} onSelect={action.run}>{action.label}</MenuItem>)}
        </Menu>
      ) : null}
    </div>
  )
}

export default SelectionBar
