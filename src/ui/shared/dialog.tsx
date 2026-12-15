import type { KeyboardEvent, ReactNode } from 'react'

import { css } from '@emotion/react'
import { X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

import IconButton from './icon-button'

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

// Keeps a long dialog's result line and buttons at its bottom edge, over the dialog's own 20px padding.
export const dialogFoot = css`
  position: sticky;
  bottom: -20px;
  margin: 8px -20px -20px;
  padding: 4px 20px 20px;
  background: var(--elevated);

  & > div {
    margin-top: 12px;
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
`

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

type Props = { title: string, onClose: () => void, onOpen?: (dialog: HTMLDialogElement) => void, children: ReactNode }

/** A modal over the native `<dialog>`: Escape closes it, Tab stays inside, and focus goes back to the opener. */
const Dialog = ({ title, onClose, onOpen, children }: Props) => {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const closing = useRef(false)
  const close = useRef(onClose)
  const opened = useRef(onOpen)
  useEffect(() => {
    close.current = onClose
  })

  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog.showModal()
    opened.current?.(dialog)
    return () => {
      closing.current = true
      dialog.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  const trap = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab' || !ref.current || event.altKey || event.ctrlKey || event.metaKey) return
    const controls = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0)
    const at = controls.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey ? (at <= 0 ? controls.length - 1 : at - 1) : (at + 1) % controls.length
    event.preventDefault()
    controls[next]?.focus()
  }

  return createPortal(
    <dialog
      ref={ref}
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
