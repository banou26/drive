import type { App } from '../../app/follow'
import type { Picking } from '../../app/picking'
import type { Notice } from './notice'
import type { ComponentProps } from 'react'

import { css } from '@emotion/react'
import { useState, useSyncExternalStore } from 'react'

import Button from '../shared/button'
import { NoticeAction, noticeOf, useEscape } from './notice'
import Picker from './picker'

const style = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  height: 100%;
  padding: 16px;
  text-align: center;

  p {
    margin: 0;
    color: var(--muted);
    font-size: 15px;
  }

  > div {
    display: flex;
    gap: 8px;
  }
`

type Host = Pick<ComponentProps<typeof Picker>, 'max' | 'attach' | 'cancel'>

const Status = ({ notice, cancel }: { notice: Notice, cancel: Host['cancel'] }) => {
  useEscape(cancel)
  return (
    <main css={style}>
      <p>{notice.line}</p>
      <div>
        <NoticeAction notice={notice} />
        <Button onClick={() => void cancel()}>Cancel</Button>
      </div>
    </main>
  )
}

const LOADING: Notice = { line: 'Loading' }
const UNREACHABLE: Notice = { line: 'FKN cannot be reached.' }

const Opened = ({ picking, ...host }: Host & { picking: Picking }) => {
  const { library } = picking
  const status = useSyncExternalStore(library.subscribe, library.status)
  const [opened, setOpened] = useState(false)
  if (status === 'ready' && !opened) setOpened(true)
  const notice = noticeOf(library, status, useSyncExternalStore(library.subscribe, library.problem))
  // As on Drive's own page, a connection lost later keeps what is on screen.
  return opened ? <Picker picking={picking} notice={notice} {...host} /> : <Status notice={notice ?? LOADING} cancel={host.cancel} />
}

/** Drive's picker in another app, by the state of the person's account. */
const PickerRoot = ({ app, ...host }: Host & { app: App<Picking> }) => {
  const { phase, session } = useSyncExternalStore(app.subscribe, app.state)
  if (session) return <Opened key={session.account.id ?? session.account.name} picking={session} {...host} />
  if (phase !== 'signed-out') return <Status notice={phase === 'unreachable' ? UNREACHABLE : LOADING} cancel={host.cancel} />
  return <Status notice={{ line: 'Your encrypted files and photos', action: ['Sign in with FKN', app.signIn] }} cancel={host.cancel} />
}

export default PickerRoot
