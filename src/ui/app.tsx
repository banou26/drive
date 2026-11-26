import type { AccountInfo, Platform } from '../platform/port'

import { css } from '@emotion/react'
import { useEffect, useState } from 'react'

const barStyle = css`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  height: 56px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
`

const nameStyle = css`
  font-size: 18px;
  font-weight: 600;
`

const accountStyle = css`
  display: flex;
  align-items: center;
  gap: 12px;
`

const buttonStyle = css`
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border-ctrl);
  border-radius: 6px;
  background: var(--control);
  cursor: pointer;

  &:hover {
    background: var(--control-hover);
  }
`

const App = ({ platform }: { platform: Platform }) => {
  const [account, setAccount] = useState<AccountInfo | null | undefined>(undefined)

  useEffect(() => {
    let live = true
    let stop = () => {}
    const refresh = () =>
      platform.account.info().then(
        info => live && setAccount(info),
        () => live && setAccount(null),
      )
    void refresh()
    void platform.account.onChange(() => void refresh()).then(unsubscribe => {
      if (live) stop = unsubscribe
      else unsubscribe()
    })
    return () => {
      live = false
      stop()
    }
  }, [platform])

  return (
    <header css={barStyle}>
      <span css={nameStyle}>Drive</span>
      {account === undefined ? null : account ? (
        <div css={accountStyle}>
          <span>{account.name}</span>
          <button type="button" css={buttonStyle} onClick={() => void platform.account.logout()}>Sign out</button>
        </div>
      ) : (
        <button type="button" css={buttonStyle} onClick={() => void platform.account.login()}>Sign in</button>
      )}
    </header>
  )
}

export default App
