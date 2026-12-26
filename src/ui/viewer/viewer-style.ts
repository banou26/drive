import { css } from '@emotion/react'

import { COVER } from '../theme'

export const viewerStyle = css`
  position: fixed;
  inset: 0;
  z-index: 30;
  width: 100vw;
  max-width: none;
  height: 100%;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  overflow: clip;
  isolation: isolate;
  background: var(--bg);
  color: var(--text);

  &[open] {
    display: grid;
    grid-template-rows: calc(56px + ${COVER}) minmax(0, 1fr);
  }
`

// Opened from Photos or an album, the viewer is black whatever the theme.
export const darkStyle = css`
  --bg: #000;
  --surface: #000;
  --text: #fff;
  --muted: rgba(255, 255, 255, 0.72);
  --border: rgba(255, 255, 255, 0.14);
  --hover-wash: rgba(255, 255, 255, 0.12);
  --accent: #4c8dff;
  --focus: #6ca2ff;
  color-scheme: dark;
  background: #000;
  color: #fff;
`

export const mainStyle = css`
  position: relative;
  display: flex;
  min-height: 0;
`

export const headStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: ${COVER} 8px 0;
  border-bottom: 1px solid var(--border);
`

export const nameStyle = css`
  min-width: 0;
  margin: 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
`

export const countStyle = css`
  flex: none;
  color: var(--muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
`

export const actionsStyle = css`
  display: flex;
  flex: none;
  gap: 4px;
  margin-left: auto;
`

export const bodyStyle = css`
  position: relative;
  display: grid;
  flex: 1;
  min-width: 0;
  grid-template-columns: 48px minmax(0, 1fr) 48px;
  grid-template-rows: minmax(0, 1fr);
  align-items: center;
  min-height: 0;

  > div {
    height: 100%;
    min-width: 0;
  }
`

export const edgeStyle = css`
  justify-self: center;
`

export const errorStyle = css`
  position: absolute;
  bottom: 16px;
  left: 50%;
  margin: 0;
  color: var(--danger);
  font-size: 13px;
  transform: translateX(-50%);
`

// Left and Right belong to the element in focus when it is a control of its own.
export const OWN_KEYS = 'audio, input, [data-player]'
