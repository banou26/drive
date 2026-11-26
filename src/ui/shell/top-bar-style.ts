import { css } from '@emotion/react'

export const NARROW = '@media (max-width: 719px)'

export const hideNarrow = css`
  ${NARROW} {
    display: none;
  }
`

export const showNarrow = css`
  display: none;

  ${NARROW} {
    display: inline-flex;
  }
`
