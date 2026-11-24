import { css } from '@emotion/react'
import { ConnectButton } from '@fkn/lib/react'
import { ChevronDown, ExternalLink, LogOut } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useDrive, useDriveSnapshot } from '../drive/hooks'

const MANAGE_URL = 'https://fkn.app/account'

const placeholderStyle = css`
  width: 150px;
  height: 40px;
  flex: none;
`

const mockConnectStyle = css`
  flex: none;
  width: 150px;
  height: 40px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--control);
  color: var(--text);
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;

  &:hover {
    background: var(--control-hover);
  }
`

const wrapStyle = css`
  position: relative;
  flex: none;
`

const triggerStyle = css`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 4px 10px 4px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--control);
  color: var(--text);
  cursor: pointer;

  &:hover,
  &[aria-expanded='true'] {
    background: var(--control-hover);
    border-color: var(--border-strong);
  }

  .who {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.15;
    min-width: 0;
  }

  .name {
    font-size: 0.8125rem;
    font-weight: 600;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tier {
    font-size: 0.625rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }

  .tier.premium {
    color: var(--ok);
  }

  .tier.free {
    color: var(--muted);
  }

  .chevron {
    color: var(--muted);
    flex: none;
    transition: transform 120ms ease;
  }

  &[aria-expanded='true'] .chevron {
    transform: rotate(180deg);
  }
`

const menuStyle = css`
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  min-width: 196px;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--elevated);
  box-shadow: var(--shadow);
  display: grid;
  gap: 2px;

  .item {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 8px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    font-size: 0.875rem;
    text-align: left;
    cursor: pointer;

    &:hover:not(:disabled) {
      background: var(--control);
    }

    &:disabled {
      opacity: 0.55;
      cursor: default;
    }
  }
`

export const AccountWidget = () => {
  const { store } = useDrive()
  const { status, account } = useDriveSnapshot()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuOpen = Boolean(account) && open
  const isBusy = Boolean(account) && busy

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  if (status === 'loading' && !account) return <div css={placeholderStyle} aria-hidden="true" />

  if (!account) {
    if (import.meta.env.VITE_DRIVE_MOCK === '1') {
      return (
        <button css={mockConnectStyle} type="button" onClick={() => void store.login()}>
          Connect FKN
        </button>
      )
    }
    return <ConnectButton style={{ flex: 'none', width: 150, height: 40 }} />
  }

  const onDisconnect = async () => {
    setBusy(true)
    try {
      await store.logout()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  return (
    <div css={wrapStyle} ref={rootRef}>
      <button
        css={triggerStyle}
        type="button"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={`FKN account: ${account.name || 'Account'}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="who">
          <span className="name">{account.name || 'Account'}</span>
          <span className={`tier ${account.premium ? 'premium' : 'free'}`}>
            {account.premium ? 'Premium' : 'Free'}
          </span>
        </span>
        <ChevronDown size={15} className="chevron" />
      </button>
      {menuOpen && (
        <div css={menuStyle} role="menu">
          <a className="item" role="menuitem" href={MANAGE_URL} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
            <ExternalLink size={15} />
            Manage account
          </a>
          <button className="item" role="menuitem" type="button" disabled={isBusy} onClick={() => void onDisconnect()}>
            <LogOut size={15} />
            {isBusy ? 'Disconnecting...' : 'Disconnect'}
          </button>
        </div>
      )}
    </div>
  )
}
