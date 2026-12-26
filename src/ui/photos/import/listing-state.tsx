import type { ReactNode } from 'react'
import type { ListingState } from './use-pages'

import { css } from '@emotion/react'

import Button from '../../shared/button'
import GooglePhotosSignIn from '../../shared/google-photos-sign-in'
import Fallback from '../../viewer/fallback'

const lineStyle = css`
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-height: 40px;
  padding: 4px 16px;
  color: var(--warn);
  font-size: 13px;

  button {
    color: var(--text);
  }
`

/** One line above what is listed, and what to do about it. */
export const Line = ({ children }: { children: ReactNode }) => <div css={lineStyle} role="status">{children}</div>

type Props = { state: ListingState, onAgain: () => void }

const Failed = ({ onAgain }: Pick<Props, 'onAgain'>) => (
  <>
    <span>Google Photos cannot be reached.</span>
    <Button onClick={onAgain}>Try again</Button>
  </>
)

/** What a listing with nothing in it shows. `none` is said when there is nothing to list. */
export const Nothing = ({ state, onAgain, none }: Props & { none: string }) => {
  if (state === 'loading') return <Fallback line="Loading" delayed />
  if (state === 'signed-out') return <GooglePhotosSignIn primary />
  return state === 'failed' ? <Failed onAgain={onAgain} /> : none
}

/** The line above a listing that stopped before its end. */
export const Stopped = ({ state, onAgain }: Props) => {
  if (state === 'failed') return <Line><Failed onAgain={onAgain} /></Line>
  return state === 'signed-out' ? <Line><span>Signed out of Google Photos.</span><GooglePhotosSignIn /></Line> : null
}
