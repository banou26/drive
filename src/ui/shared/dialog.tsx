import type { KeyboardEvent, ReactNode } from 'react'

import { css } from '@emotion/react'
import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

import IconButton from './icon-button'
import { useLatest } from './use-latest'
import { useModal } from './use-modal'

const style = css`
  width: min(440px, calc(100vw - 32px));
  max-height: calc(100dvh - 40px);
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--elevated);
  color: var(--text);
  box-shadow: var(--shadow);

  &::backdrop {
    background: rgba(14, 22, 36, 0.38);
  }

  h2 {
    margin: 0 34px 16px 0;
    line-height: 32px;
    overflow-wrap: anywhere;
    font-size: 20px;
    font-weight: 500;
  }
`

export const dialogActions = css`
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;

  > button {
    height: 38px;
    padding-inline: 16px;
    border-radius: 20px;
  }
`

export const dialogField = css`
  width: 100%;
  height: 42px;
  min-width: 0;
  padding: 0 12px;
  border: 1px solid var(--border-ctrl);
  border-radius: 8px;
  background: var(--surface);
  font-size: 16px;
`

export const dialogError = css`
  margin: 8px 0 0;
  color: var(--danger);
  font-size: 13px;
  overflow-wrap: anywhere;
`

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'
const controlsOf = (dialog: HTMLDialogElement) => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)]
  .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0)

type Props = { title: string, className?: string, onClose: () => void, onOpen?: (dialog: HTMLDialogElement) => void, children: ReactNode }

/** A modal over the native `<dialog>`: Escape closes it, Tab stays inside, and focus goes back to the opener. */
const Dialog = ({ title, className, onClose, onOpen, children }: Props) => {
  const ref = useModal()
  const titleId = useId()
  const closing = useRef(false)
  const close = useLatest(onClose)
  const opened = useRef(onOpen)

  useLayoutEffect(() => {
    if (ref.current) {
      // Chromium gives the focus to a part that scrolls before the first field in it.
      if (!document.activeElement?.matches(FOCUSABLE)) controlsOf(ref.current)[0]?.focus()
      opened.current?.(ref.current)
    }
    return () => {
      closing.current = true
    }
  }, [ref])

  const trap = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab' || !ref.current || event.altKey || event.ctrlKey || event.metaKey) return
    const controls = controlsOf(ref.current)
    const at = controls.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey ? (at <= 0 ? controls.length - 1 : at - 1) : (at + 1) % controls.length
    event.preventDefault()
    controls[next]?.focus()
  }

  return createPortal(
    <dialog
      ref={ref}
      className={className}
      css={style}
      aria-labelledby={titleId}
      onKeyDown={trap}
      onCancel={event => {
        event.preventDefault()
        close.current()
      }}
      onClose={() => {
        if (!closing.current) close.current()
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
      <IconButton icon={X} label="Close" css={{ position: 'absolute', top: 20, right: 16 }} onClick={onClose} />
    </dialog>,
    document.body,
  )
}

export default Dialog
