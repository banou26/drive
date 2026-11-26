import type { ThemePreference } from '../theme'

import { css } from '@emotion/react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useApp, useSession } from '../context'
import Button from '../shared/button'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { getThemePref, setThemePref } from '../theme'

const nameStyle = css`
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
`

const groupStyle = css`
  padding: 6px 10px 2px;
  color: var(--muted);
  font-size: 12px;
`

const THEMES: Array<[ThemePreference, string]> = [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']]

const AccountMenu = () => {
  const app = useApp()
  const { account } = useSession()
  const [, navigate] = useLocation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [theme, setTheme] = useState(getThemePref)

  return (
    <>
      <Button kind="quiet" aria-haspopup="menu" aria-expanded={anchor !== null} onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
        <span css={nameStyle}>{account.name}</span>
      </Button>
      {anchor ? (
        <Menu anchor={anchor} label="Account" onClose={() => setAnchor(null)}>
          <div role="group" aria-label="Theme">
            <div css={groupStyle} aria-hidden>Theme</div>
            {THEMES.map(([value, label]) => (
              <MenuItem
                key={value}
                checked={theme === value}
                onSelect={() => {
                  setThemePref(value)
                  setTheme(value)
                }}
              >
                {label}
              </MenuItem>
            ))}
          </div>
          <MenuItem onSelect={() => navigate('/privacy')}>Privacy</MenuItem>
          <MenuItem onSelect={() => void app.signOut().catch(() => {})}>Sign out</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default AccountMenu
