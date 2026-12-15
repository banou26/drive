import type { ReactNode } from 'react'

import { css } from '@emotion/react'

export const toolbarStyle = css`
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  height: 60px;
  padding: 4px 20px 0;

  @media (max-width: 719px) {
    gap: 4px;
    padding-inline: 12px;
  }
`

/** The row above a list: where it is on the left, and the list's own controls on the right. */
const Toolbar = ({ children }: { children: ReactNode }) => <div css={toolbarStyle}>{children}</div>

export default Toolbar
