import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { Check, Copy, File, Folder, Images, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useSession } from '../context'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError, dialogField } from '../shared/dialog'
import { sendToSocial } from './social-share'

const itemStyle = css`
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 16px;
  padding: 12px;
  border-radius: 10px;
  background: var(--bg);
  font-size: 15px;
  font-weight: 500;
  overflow-wrap: anywhere;

  svg {
    flex: none;
    color: var(--muted);
  }
`

const rowStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;

  button { height: 42px; }
`

const summaryStyle = css`
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
`

type Props = {
  name: string
  kind: 'file' | 'album' | 'folder'
  link: string | null
  social?: boolean
  summary?: string
  error: string | null
  /** What to choose before the link is made. */
  option?: ReactNode
  onClose: () => void
  children: ReactNode
}

/** Copy and Social are available only for a live link. Creating one never sends a message. */
const SharePanel = ({ name, kind, link, social, summary, error, option, onClose, children }: Props) => {
  const session = useSession()
  const [success, setSuccess] = useState<'sent' | 'copied' | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const Icon = kind === 'file' ? File : kind === 'album' ? Images : Folder

  useEffect(() => {
    if (!success) return
    const timer = setTimeout(() => setSuccess(null), 2_000)
    return () => clearTimeout(timer)
  }, [success])

  const copy = async () => {
    if (!link) return
    setFailure(null)
    try {
      await navigator.clipboard.writeText(link)
      setSuccess('copied')
    } catch {
      field.current?.select()
      setFailure('Copy the selected link manually.')
    }
  }

  const send = () => {
    if (!link) return
    setFailure(null)
    sendToSocial(link, name, outcome => {
      if (!field.current || field.current.value !== link) return
      if (outcome.error) setFailure(outcome.error)
      else if (outcome.sent) setSuccess('sent')
    }, session.shares.social)
  }

  return (
    <Dialog title={social ? 'Send to Social' : 'Share'} onClose={onClose}>
      <div css={itemStyle}><Icon size={20} aria-hidden />{name}</div>
      {link ? (
        <div css={rowStyle}>
          <input ref={field} css={dialogField} aria-label="Link" value={link} readOnly onFocus={event => event.currentTarget.select()} />
          <Button onClick={() => void copy()}>
            {success === 'copied' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
            {success === 'copied' ? 'Copied' : 'Copy'}
          </Button>
        </div>
      ) : summary ? null : (
        <p css={{ margin: 0, fontSize: 14 }}>{`Anyone with the link can open this ${kind}.`}</p>
      )}
      {summary ? <p css={summaryStyle}>{summary}</p> : null}
      {option ? <div css={{ marginTop: 14 }}>{option}</div> : null}
      {error || failure ? <p role="alert" css={dialogError}>{error ?? failure}</p> : null}
      <div css={dialogActions}>
        {children}
        {link ? (
          <Button kind="primary" onClick={send}>
            <Send size={16} aria-hidden />{success === 'sent' ? 'Sent' : 'Send to Social'}
          </Button>
        ) : null}
      </div>
    </Dialog>
  )
}

export default SharePanel
