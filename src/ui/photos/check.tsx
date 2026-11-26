import type { MouseEvent } from 'react'

import { css } from '@emotion/react'
import { Check as Mark } from 'lucide-react'

const style = css`
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 2px solid var(--on-photo);
  border-radius: 50%;
  background: var(--on-photo-wash);
  color: transparent;
  cursor: pointer;
  transition: opacity 120ms, background 120ms;

  &[aria-checked='true'] {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-ink);
  }
`

const plainStyle = css`
  border-color: var(--border-ctrl);
  background: transparent;
`

type Props = { label: string, checked: boolean, plain?: boolean, className?: string, onToggle: (event: MouseEvent) => void }

/** A round check over a photo, or `plain` on the page. */
const Check = ({ label, checked, plain, className, onToggle }: Props) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={checked}
    aria-label={label}
    tabIndex={-1}
    className={className}
    css={[style, plain && !checked && plainStyle]}
    onClick={event => {
      event.stopPropagation()
      onToggle(event)
    }}
  >
    <Mark size={14} strokeWidth={3} aria-hidden />
  </button>
)

export default Check
