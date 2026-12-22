import type { ReactNode } from 'react'

import { css } from '@emotion/react'

const checkStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;

  input {
    width: 16px;
    height: 16px;
    margin: 0;
  }
`

const Checkbox = ({ label, checked, disabled, onChange }: {
  label: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) => (
  <label css={checkStyle}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    {label}
  </label>
)

export default Checkbox
