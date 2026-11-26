import type { ButtonHTMLAttributes } from 'react'

import { css } from '@emotion/react'
import { forwardRef } from 'react'

export type ButtonKind = 'default' | 'primary' | 'danger' | 'quiet'

const base = css`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 6px;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms;

  &:disabled {
    opacity: 0.5;
    cursor: default;
  }
`

const kinds = {
  default: css`
    border-color: var(--border-strong);
    background: var(--control);

    &:hover:not(:disabled) {
      background: var(--control-hover);
    }

    &:active:not(:disabled) {
      background: var(--control-active);
    }
  `,
  primary: css`
    background: var(--accent);
    color: var(--accent-ink);

    &:hover:not(:disabled) {
      background: var(--accent-hover);
    }
  `,
  danger: css`
    background: var(--danger);
    color: var(--accent-ink);

    &:hover:not(:disabled) {
      opacity: 0.9;
    }
  `,
  quiet: css`
    background: transparent;

    &:hover:not(:disabled) {
      background: var(--hover-wash);
    }
  `,
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind }

const Button = forwardRef<HTMLButtonElement, Props>(({ kind = 'default', type = 'button', ...props }: Props, ref) => (
  <button ref={ref} type={type} css={[base, kinds[kind]]} {...props} />
))

export default Button
