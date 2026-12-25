import { css } from '@emotion/react'
import { createPortal } from 'react-dom'

import { useModal } from '../shared/use-modal'
import Rail from './rail'

const style = css`
  width: 284px;
  max-width: calc(100vw - 48px);
  height: 100%;
  max-height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0 20px 20px 0;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow);

  &::backdrop {
    background: rgba(14, 22, 36, 0.38);
  }
`

/** The rail as a modal panel on narrow screens. Following a link closes it. */
const Drawer = ({ onClose }: { onClose: () => void }) => {
  const ref = useModal()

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
