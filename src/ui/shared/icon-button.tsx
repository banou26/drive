import type { ButtonHTMLAttributes, ComponentType } from 'react'

import { css } from '@emotion/react'
import { forwardRef } from 'react'

const style = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  transition: background 120ms;

  &:hover:not(:disabled) {
    background: var(--hover-wash);
    color: var(--text);
  }

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
`

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: ComponentType<{ size?: number, fill?: string, 'aria-hidden'?: boolean }>
  label: string
  fill?: boolean
}

const IconButton = forwardRef<HTMLButtonElement, Props>(({ icon: Icon, label, fill, type = 'button', ...props }: Props, ref) => (
  <button ref={ref} type={type} aria-label={label} title={label} css={style} {...props}>
    <Icon size={16} aria-hidden fill={fill ? 'currentColor' : 'none'} />
  </button>
))

export default IconButton
