import { css } from '@emotion/react'
import { useEffect, useState } from 'react'
import { Link } from 'wouter'

import { site, SITE_NAME } from '../../site'
import Button from '../shared/button'

const style = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  max-width: 360px;
  min-height: 100%;
  margin: 0 auto;
  padding: 24px 16px;
  text-align: center;

  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 600;
  }

  p {
    margin: 0;
    font-size: 15px;
  }
`

const linkStyle = css`
  color: var(--muted);
  font-size: 13px;

  &:hover {
    color: var(--text);
    text-decoration: underline;
  }
`

const DELAY_MS = 500

type Props = {
  title?: string
  line?: string
  action?: { label: string, run: () => unknown }
  privacy?: boolean
  /** Draws nothing for the first half second, so a quick load never flashes. */
  delayed?: boolean
}

const StatusScreen = ({ title, line, action, privacy, delayed }: Props) => {
  const [shown, setShown] = useState(!delayed)

  useEffect(() => {
    document.title = SITE_NAME[site]
  }, [])

  useEffect(() => {
    if (!delayed) return
    const timer = setTimeout(() => setShown(true), DELAY_MS)
    return () => clearTimeout(timer)
  }, [delayed])

  if (!shown) return null
  return (
    <main css={style}>
      {title ? <h1>{title}</h1> : null}
      {line ? <p>{line}</p> : null}
      {action ? <Button kind="primary" onClick={() => void action.run()}>{action.label}</Button> : null}
      {privacy ? <Link href="/privacy" css={linkStyle}>Privacy</Link> : null}
    </main>
  )
}

export default StatusScreen
