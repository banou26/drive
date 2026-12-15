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

export const ROW_HEIGHT = 48

export const HEADER_HEIGHT = 42

const columns = (location: boolean) => css`
  display: grid;
  grid-template-columns: ${location ? 'minmax(0, 1fr) minmax(0, 0.52fr)' : 'minmax(0, 1fr)'} minmax(126px, 18%) minmax(80px, 12%) var(--actions-width, 36px);
  align-items: center;
  column-gap: 12px;
  padding: 0 14px 0 20px;

  @container listing (max-width: 760px) {
    grid-template-columns: minmax(0, 1fr) 116px 78px var(--compact-actions, 36px);

    [data-location] { display: none; }
  }

  ${NARROW} {
    padding: 0 8px 0 12px;
    column-gap: 6px;
    grid-template-columns: minmax(0, 1fr) 68px var(--compact-actions, 36px);

    [data-wide] { display: none; }
  }
`

export const emptyStyle = css`
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  min-height: 80%;
  padding: 32px 16px;
  color: var(--muted);
  font-size: 14px;
  text-align: center;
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
  background: var(--marquee-wash);
  pointer-events: none;
`
