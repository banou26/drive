import { css } from '@emotion/react'
import { Keyboard } from 'lucide-react'
import { Fragment, useState } from 'react'
import { useLocation } from 'wouter'

import Button from '../shared/button'
import Dialog, { dialogActions } from '../shared/dialog'
import IconButton from '../shared/icon-button'
import { hideNarrow } from './top-bar-style'

const style = css`
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 12px 8px;
  margin: 0;
  font-size: 14px;

  dd {
    margin: 0;
    text-align: right;
  }

  kbd {
    display: inline-block;
    min-width: 24px;
    margin-left: 4px;
    padding: 2px 6px;
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    background: var(--bg);
    font: inherit;
    font-size: 13px;
    text-align: center;
  }
`

const keys = [
  ['Search', '/'],
  ['Move selection', '↑', '↓'],
  ['Extend selection', 'Shift', '↑ / ↓'],
  ['Select all', 'Ctrl / ⌘', 'A'],
  ['Open', 'Enter'],
  ['Preview file', 'Space'],
  ['Rename', 'F2'],
  ['More actions', 'Shift', 'F10'],
  ['Move to trash', 'Delete'],
  ['Undo move or trash', 'Ctrl / ⌘', 'Z'],
  ['Clear selection', 'Esc'],
]

const Shortcuts = () => {
  const [open, setOpen] = useState(false)
  const [location] = useLocation()
  if (!location.startsWith('/files')) return null
  return (
    <span css={hideNarrow}>
      <IconButton icon={Keyboard} size={21} label="Keyboard shortcuts" onClick={() => setOpen(true)} />
      {open ? (
        <Dialog title="Keyboard shortcuts" onClose={() => setOpen(false)}>
          <dl css={style}>
            {keys.map(([label, ...buttons]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{buttons.map(key => <kbd key={key}>{key}</kbd>)}</dd>
              </Fragment>
            ))}
          </dl>
          <div css={dialogActions}><Button kind="primary" onClick={() => setOpen(false)}>Done</Button></div>
        </Dialog>
      ) : null}
    </span>
  )
}

export default Shortcuts
