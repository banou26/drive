import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { Check } from 'lucide-react'
import { useContext } from 'react'

import { MenuClose } from './menu'

export const menuItemStyle = css`
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 14px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;

  @media (pointer: coarse) {
    height: 44px;
  }

  > svg {
    flex: none;
    color: var(--muted);
  }

  &:hover:not(:disabled, [aria-disabled='true']), &:focus:not([aria-disabled='true']), &[aria-expanded='true'] {
    background: var(--hover-wash);
    outline: none;
  }

  &:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }

  &[role='menuitemradio'][aria-checked='true'] {
    color: var(--accent);
  }

  &:disabled, &[aria-disabled='true'] {
    opacity: 0.5;
    cursor: default;
  }
`

const markStyle = css`
  display: inline-flex;
  flex: none;
  width: 16px;
`

type Props = { onSelect: () => void, checked?: boolean, disabled?: boolean, children: ReactNode }

/** Closes the menu, then runs `onSelect` in the same click, so a picker it opens still has the gesture. */
const MenuItem = ({ onSelect, checked, disabled, children }: Props) => {
  const close = useContext(MenuClose)
  const radio = checked !== undefined
  return (
    <button
      type="button"
      role={radio ? 'menuitemradio' : 'menuitem'}
      aria-checked={radio ? checked : undefined}
      tabIndex={-1}
      disabled={disabled}
      css={menuItemStyle}
      onClick={() => {
        close()
        onSelect()
      }}
    >
      {radio ? <span css={markStyle} aria-hidden>{checked ? <Check size={16} /> : null}</span> : null}
      {children}
    </button>
  )
}

export default MenuItem
