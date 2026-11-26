import { css } from '@emotion/react'
import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

import Rail from './rail'

const style = css`
  width: 232px;
  max-width: calc(100vw - 48px);
  height: 100%;
  max-height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-right: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow);

  &::backdrop {
    background: color-mix(in srgb, var(--bg) 60%, transparent);
  }
`

/** The rail as a modal panel on narrow screens. Following a link closes it. */
const Drawer = ({ onClose }: { onClose: () => void }) => {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = ref.current
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog?.showModal()
    return () => {
      dialog?.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  return createPortal(
    <dialog
      ref={ref}
      css={style}
      aria-label="Sections"
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
      onClick={event => {
        const target = event.target as HTMLElement
        if (target === ref.current || target.closest('a')) onClose()
      }}
    >
      <Rail />
    </dialog>,
    document.body,
  )
}

export default Drawer
