import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { useEffect, useState } from 'react'

import Button from '../shared/button'

const style = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  padding: 24px 16px;
  color: var(--muted);
  font-size: 14px;
  text-align: center;

  p {
    margin: 0;
  }
`

const DELAY_MS = 300

type Props = { line: string, delayed?: boolean, onDownload?: () => void, children?: ReactNode }

/** A line in place of a preview, with a Download button when one is given. `delayed` draws nothing for 300 ms. */
const Fallback = ({ line, delayed, onDownload, children }: Props) => {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!delayed) return
    const timer = setTimeout(() => setShown(true), DELAY_MS)
    return () => clearTimeout(timer)
  }, [delayed])

  if (delayed && !shown) return null
  return (
    <div css={style}>
      {children}
      <p>{line}</p>
      {onDownload ? <Button kind="primary" onClick={onDownload}>Download</Button> : null}
    </div>
  )
}

export default Fallback
