import type { ThemePreference } from '../theme'

import { css } from '@emotion/react'
import { LogOut, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'wouter'

import { useApp, useSession } from '../context'
import Menu from '../shared/menu'
import MenuItem from '../shared/menu-item'
import { getThemePref, setThemePref } from '../theme'

const avatarStyle = css`
  display: grid;
  flex: none;
  width: 36px;
  height: 36px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;

  &:hover, &[aria-expanded='true'] {
    box-shadow: 0 0 0 4px var(--control-hover);
  }
`

const nameStyle = css`
  max-width: 240px;
  padding: 8px 12px;
  overflow-wrap: anywhere;
  font-size: 15px;
  font-weight: 600;
`

const groupStyle = css`
  padding: 6px 12px 4px;
  color: var(--muted);
  font-size: 12px;
`

const THEMES: Array<[ThemePreference, string, typeof Sun]> = [['system', 'System', Monitor], ['dark', 'Dark', Moon], ['light', 'Light', Sun]]

const AccountMenu = () => {
  const app = useApp()
  const { account } = useSession()
  const [, navigate] = useLocation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [theme, setTheme] = useState(getThemePref)

  return (
    <>
      <button
        type="button"
        css={avatarStyle}
        aria-label={`Account, ${account.name}`}
        title={account.name}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={event => setAnchor(anchor ? null : event.currentTarget)}
      >
        {Array.from(account.name.trim())[0]?.toUpperCase()}
      </button>
      {anchor ? (
        <Menu anchor={anchor} label="Account" onClose={() => setAnchor(null)}>
          <div css={nameStyle}>{account.name}</div>
          <hr />
          <div role="group" aria-label="Theme">
            <div css={groupStyle} aria-hidden>Theme</div>
            {THEMES.map(([value, label, Icon]) => (
              <MenuItem
                key={value}
                checked={theme === value}
                onSelect={() => {
                  setThemePref(value)
                  setTheme(value)
                }}
              >
                <Icon size={16} aria-hidden />{label}
              </MenuItem>
            ))}
          </div>
          <hr />
          <MenuItem onSelect={() => navigate('/privacy')}><ShieldCheck size={17} aria-hidden />Privacy</MenuItem>
          <MenuItem onSelect={() => void app.signOut().catch(() => {})}><LogOut size={17} aria-hidden />Sign out</MenuItem>
        </Menu>
      ) : null}
    </>
  )
}

export default AccountMenu
