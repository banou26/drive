import { css } from '@emotion/react'
import { memo } from 'react'

import Check from './check'

const style = css`
  position: absolute;
  right: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 8px 0;
  font-size: 14px;
  font-weight: 500;

  .check {
    display: none;
  }

  &:hover .check, &:focus-within .check, [data-selecting] & .check {
    display: inline-flex;
  }
`

type Props = { label: string, top: number, height: number, checked: boolean, onToggle?: () => void }

const DayHeader = ({ label, top, height, checked, onToggle }: Props) => (
  <div role="row" css={style} style={{ top, height }}>
    <div role="rowheader" css={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {onToggle ? <Check className="check" plain label={`Select ${label}`} checked={checked} onToggle={onToggle} /> : null}
      {label}
    </div>
  </div>
)

export default memo(DayHeader)
