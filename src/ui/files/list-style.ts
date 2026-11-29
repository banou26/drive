import { css, keyframes } from '@emotion/react'

import { NARROW } from '../shell/top-bar-style'

const spin = keyframes`
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
`

export const spinStyle = css`
  flex: none;
  animation: ${spin} 0.9s linear infinite;
`

export const draggingStyle = css`
  user-select: none;
`

export const ROW_HEIGHT = 40

export const HEADER_HEIGHT = 36

const columns = (location: boolean) => css`
  display: grid;
  grid-template-columns: ${location ? 'minmax(0, 1fr) minmax(0, 0.6fr)' : 'minmax(0, 1fr)'} 128px 88px 40px;
  align-items: center;
  column-gap: 12px;
  padding: 0 8px 0 16px;

  ${NARROW} {
    grid-template-columns: minmax(0, 1fr) 72px 40px;

    [data-wide] {
      display: none;
    }
  }
`

const PLAIN = columns(false)
const LOCATED = columns(true)

/** The grid columns, shared by the header and every row so they line up. */
export const columnsStyle = (location: boolean) => (location ? LOCATED : PLAIN)

export const secondaryStyle = css`
  overflow: hidden;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
`

export const dropStyle = css`
  outline: 2px dashed var(--accent);
  outline-offset: -2px;
`

export const marqueeBoxStyle = css`
  position: absolute;
  z-index: 2;
  border: 1px solid var(--accent);
  border-radius: 3px;
  background: var(--accent-wash);
  pointer-events: none;
`
