import { css } from '@emotion/react'

import { COVER } from '../theme'

export const pageStyle = css`
  height: 100%;
  overflow-y: auto;
`

export const pageClipStyle = css`
  min-height: 100%;
  overflow-x: clip;
  isolation: isolate;
`

export const headStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 16px;
  height: calc(56px + ${COVER});
  padding: ${COVER} 20px 0;
  border-bottom: 1px solid var(--border);
  font-size: 16px;
  font-weight: 600;

  nav {
    margin-left: auto;
  }
`

export const linksStyle = css`
  display: flex;
  gap: 16px;
  font-size: 13px;
  font-weight: 400;

  a {
    color: var(--muted);
  }

  a:hover {
    color: var(--text);
    text-decoration: underline;
  }
`
