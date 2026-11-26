import type { App as AppModel } from '../app/app'

import { css } from '@emotion/react'
import { useSyncExternalStore } from 'react'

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

const App = ({ app }: { app: AppModel }) => {
  const state = useSyncExternalStore(app.subscribe, app.state)
  const account = state.session?.account

  return (
    <header css={barStyle}>
      <span css={nameStyle}>Drive</span>
      {state.phase === 'loading' ? null : account ? (
        <div css={accountStyle}>
          <span>{account.name}</span>
          <button type="button" css={buttonStyle} onClick={() => void app.signOut().catch(() => {})}>Sign out</button>
        </div>
      ) : (
        <button type="button" css={buttonStyle} onClick={() => void app.signIn().catch(() => {})}>Sign in</button>
      )}
    </header>
  )
}

export default App
