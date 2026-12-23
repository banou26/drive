import type { SerializedStyles } from '@emotion/react'

import { css } from '@emotion/react'
import { ChevronDown, Download, FolderInput, RotateCcw, Share2, Star, StarOff, Trash2, X } from 'lucide-react'
import { useState } from 'react'

import Button from '../shared/button'
import IconButton from '../shared/icon-button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { NARROW } from '../shell/top-bar-style'

const toolbarStyle = css`
  display: flex;
  container: selection / inline-size;
  flex: none;
  align-items: center;
  gap: 10px;
  height: 48px;
  margin: 0 12px;
  padding: 0 10px;
  border-radius: 24px;
  background: var(--accent-wash);

  ${NARROW} {
    gap: 4px;
    margin-inline: 8px;
    padding-inline: 8px;
  }
`

const icons = new Map([
  ['Download', Download], ['Share', Share2], ['Star', Star], ['Unstar', StarOff],
  ['Move', FolderInput], ['Restore', RotateCcw], ['Move to trash', Trash2], ['Delete forever', Trash2], ['Delete', Trash2],
])

const countStyle = css`
  margin-right: 4px;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

const actionsStyle = css`
  display: flex;
  gap: 4px;
  min-width: 0;
  button { padding-inline: 9px; }

  @container selection (max-width: 680px) { display: none; }
`

const menuStyle = css`
  display: none;
  margin-left: auto;

  @container selection (max-width: 680px) { display: inline-flex; }
`

/** One thing the selection can have done to it. */
export type BarAction = { label: string, run: () => void, disabled?: boolean }

const label = (name: string) => {
  const Icon = icons.get(name)
  return <>{Icon ? <Icon size={16} aria-hidden /> : null}{name}</>
}

/** The same actions in a selection's context menu and its narrow toolbar. */
export const ActionItems = ({ actions }: { actions: readonly BarAction[] }) => (
  <>
    {actions.map(action => <MenuItem key={action.label} disabled={action.disabled} onSelect={action.run}>{label(action.label)}</MenuItem>)}
  </>
)

type Props = { count: number, onClear: () => void, extra?: SerializedStyles, actions: readonly BarAction[] }

/** Takes the place of the toolbar while rows are selected. On a phone its actions sit behind one "Actions" menu, at the same height. */
const SelectionBar = ({ count, onClear, extra, actions }: Props) => {
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  return (
    <div css={[toolbarStyle, extra]} role="toolbar" aria-label="Selection">
      <IconButton icon={X} label="Clear selection" onClick={onClear} />
      <span css={countStyle} aria-live="polite">{`${count} selected`}</span>
      <div css={actionsStyle}>
        {actions.map(action => <Button key={action.label} kind="quiet" disabled={action.disabled} onClick={action.run}>{label(action.label)}</Button>)}
      </div>
      <span css={menuStyle}>
        <Button kind="quiet" aria-haspopup="menu" aria-expanded={menu !== null} onClick={event => setMenu(menu ? null : event.currentTarget)}>Actions<ChevronDown size={15} aria-hidden /></Button>
      </span>
      {menu ? (
        <Menu anchor={menu} label="Actions" onClose={() => setMenu(null)}>
          <ActionItems actions={actions} />
        </Menu>
      ) : null}
    </div>
  )
}

export default SelectionBar
