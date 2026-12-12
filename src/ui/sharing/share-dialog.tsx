import type { Id } from '../../domain/types'

import { css } from '@emotion/react'
import { useEffect, useRef, useState } from 'react'

import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError, dialogField } from '../shared/dialog'
import { messageOf } from '../shared/message'
import { linkOf } from './share-link'
import { sendToSocial } from './social-share'
import { stopFailure, stopSharing, useRunning } from './stopping'

const rowStyle = css`
  display: flex;
  gap: 8px;
`

const COPIED_MS = 2_000

const ShareDialog = ({ id, onClose }: { id: Id, onClose: () => void }) => {
  const session = useSession()
  const { view } = useLibrary()
  const stopping = useRunning().has(id)
  const link = linkOf(view, id)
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
    session.share(id).catch((failure: unknown) => setError(messageOf(failure)))
  }

  const copy = () => {
    if (link) navigator.clipboard.writeText(link).then(() => setCopied(true), () => {})
  }

  const sendSocial = () => {
    if (!link) return
    setError(null)
    sendToSocial(link, view.nodes.get(id)?.name ?? '', outcome => {
      if (!mounted.current) return
      if (outcome.error) setError(outcome.error)
      else if (outcome.sent) setSocialSent(true)
    }, session.shares.social)
  }

  const stop = () => {
    setError(null)
    stopSharing(session, id).catch((failure: unknown) => setError(stopFailure(failure)))
  }

  return (
    <Dialog title="Share" onClose={onClose}>
      {link === null ? (
        <p css={{ margin: 0, fontSize: 14 }}>Anyone with the link can open this file.</p>
      ) : (
        <div css={rowStyle}>
          <input css={dialogField} aria-label="Link" value={link} readOnly onFocus={event => event.currentTarget.select()} />
          <Button onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
        </div>
      )}
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        {link === null
          ? <Button kind="primary" onClick={create}>Create link</Button>
          : (
              <>
                <Button disabled={stopping} onClick={stop}>{stopping ? 'Stopping' : 'Stop sharing'}</Button>
                <Button kind="primary" onClick={sendSocial}>{socialSent ? 'Sent' : 'Send to Social'}</Button>
              </>
            )}
      </div>
    </Dialog>
  )
}

export default ShareDialog
