import type { Id, Share } from '../../domain/types'
import type { Ending } from './links'

import { css } from '@emotion/react'
import { useEffect, useRef, useState } from 'react'

import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError, dialogField } from '../shared/dialog'
import { linkSummary } from '../shared/format'
import { endFailure, endingOf, endLink, linkState, makeFailure, makeKey, makeLink, stoppingText } from './links'
import { sendToSocial } from './social-share'
import { useRunning } from './stopping'

const rowStyle = css`
  display: flex;
  gap: 8px;
`

const lineStyle = css`
  margin: 0;
  font-size: 14px;
`

const summaryStyle = css`
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
`

const COPIED_MS = 2_000

const EndButton = ({ ending, onClick }: { ending: Ending, onClick: () => void }) =>
  ending !== null && ending !== 'retry'
    ? <Button disabled>{stoppingText(ending.busy)}</Button>
    : <Button onClick={onClick}>{ending === 'retry' ? 'Try again' : 'Stop sharing'}</Button>

type Props = { kind: Share['kind'], target: Id, onClose: () => void }

/** The link of a folder or an album: made, copied and stopped here. */
const LinkDialog = ({ kind, target, onClose }: Props) => {
  const session = useSession()
  const { view } = useLibrary()
  const running = useRunning()
  const state = linkState(view, kind, target)
  const share = state && ('live' in state ? state.live : state.ending)
  const making = running.get(makeKey(kind, target))
  const [copied, setCopied] = useState(false)
  const [socialSent, setSocialSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => () => {
    mounted.current = false
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!socialSent) return
    const timer = setTimeout(() => setSocialSent(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [socialSent])

  const create = () => {
    setError(null)
    makeLink(session, kind, target).catch((failure: unknown) => setError(makeFailure(failure)))
  }

  const copy = (link: string) => navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})

  const sendSocial = (link: string, title: string) => {
    setError(null)
    sendToSocial(link, title, outcome => {
      if (!mounted.current) return
      if (outcome.error) setError(outcome.error)
      else if (outcome.sent) setSocialSent(true)
    }, session.shares.social)
  }

  const stop = (id: Id) => {
    setError(null)
    endLink(session, id).catch((failure: unknown) => setError(endFailure(failure)))
  }

  return (
    <Dialog title="Share" onClose={onClose}>
      {share === null ? <p css={lineStyle}>{`Anyone with the link can open this ${kind}.`}</p> : (
        <>
          {state && 'live' in state ? (
            <div css={rowStyle}>
              <input css={dialogField} aria-label="Link" value={session.shares.url(share)} readOnly onFocus={event => event.currentTarget.select()} />
              <Button onClick={() => void copy(session.shares.url(share))}>{copied ? 'Copied' : 'Copy'}</Button>
            </div>
          ) : null}
          <p css={summaryStyle}>{linkSummary(share.count, share.madeAt)}</p>
        </>
      )}
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        {share === null ? (
          <Button kind="primary" disabled={making !== undefined} onClick={create}>
            {making === undefined ? 'Create link' : making ? `Preparing ${making.done} of ${making.total}` : 'Preparing'}
          </Button>
        ) : (
          <>
            <EndButton ending={endingOf(share, running)} onClick={() => stop(share.id)} />
            {state && 'live' in state
              ? <Button kind="primary" onClick={() => sendSocial(session.shares.url(share), share.name)}>{socialSent ? 'Sent' : 'Send to Social'}</Button>
              : null}
          </>
        )}
      </div>
    </Dialog>
  )
}

export default LinkDialog
