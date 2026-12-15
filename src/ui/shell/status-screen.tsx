import { css } from '@emotion/react'
import { useEffect, useState } from 'react'
import { Link } from 'wouter'

import { site, SITE_NAME } from '../../site'
import Button from '../shared/button'
import FolderArt from '../shared/folder-art'
import { COVER } from '../theme'

const style = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  max-width: 360px;
  text-align: center;
  min-height: 100%;
  margin: 0 auto;
  padding: max(24px, ${COVER}) 16px 24px;

  > button {
    height: 44px;
    min-width: 164px;
    padding-inline: 24px;
    border-radius: 24px;
    font-size: 15px;
  }

  h1 {
    margin: 0;
    font-size: 32px;
    font-weight: 500;
    letter-spacing: -0.8px;
  }

  p {
    margin: 0;
    font-size: 15px;
    color: var(--muted);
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
      {title ? (
        <>
          <FolderArt width={204} />
          <h1>{title}</h1>
        </>
      ) : <img src={`/${site}.svg`} width={42} height={42} alt="" />}
      {line ? <p>{line}</p> : null}
      {action ? <Button kind="primary" onClick={() => void action.run()}>{action.label}</Button> : null}
      {privacy ? <Link href="/privacy" css={linkStyle}>Privacy</Link> : null}
    </main>
  )
}

export default StatusScreen
