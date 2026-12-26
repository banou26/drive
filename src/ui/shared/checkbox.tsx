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

  input[role=switch] {
    appearance: none;
    flex: none;
    width: 36px;
    height: 22px;
    padding: 3px;
    border-radius: 12px;
    background: var(--muted);
    color: var(--surface);
    cursor: pointer;

    &::before {
      content: '';
      display: block;
      width: 16px;
      height: 16px;
      border-radius: 50%;
      background: currentColor;
    }

    &:checked {
      background: var(--accent);
      color: var(--accent-ink);

      &::before {
        margin-left: auto;
      }
    }

    &:disabled {
      opacity: 0.6;
      cursor: wait;
    }
  }
`

const Checkbox = ({ label, checked, disabled, role, onChange }: {
  label: ReactNode
  role?: 'switch'
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) => (
  <label css={checkStyle}>
    <input type="checkbox" role={role} checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    {label}
  </label>
)

export default Checkbox
