import type { ReactNode } from 'react'
import type { InfoRow } from './info'

import { ChevronLeft, ChevronRight, Info, X } from 'lucide-react'
import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import IconButton from '../shared/icon-button'
import { useLatest } from '../shared/use-latest'
import { useModal } from '../shared/use-modal'
import InfoPanel from './info-panel'
import { actionsStyle, bodyStyle, countStyle, darkStyle, edgeStyle, errorStyle, headStyle, mainStyle, nameStyle, OWN_KEYS, viewerStyle } from './viewer-style'

type Props<Key> = {
  name: string
  /** The files of the list it was opened from, which it steps through, and the one it shows. */
  keys: readonly Key[]
  shown: Key
  isDark?: boolean
  /** Without it there is no Info button. */
  info?: () => readonly InfoRow[]
  actions: ReactNode
  error?: string
  onShow: (key: Key) => void
  onClose: () => void
  children: ReactNode
}

/** What every viewer has around its file, over the list it was opened from. */
const ViewerFrame = <Key extends string | number>({ name, keys, shown, isDark, info, actions, error, onShow, onClose, children }: Props<Key>) => {
  const ref = useModal('cover')
  const [hasInfo, setHasInfo] = useState(false)
  const at = keys.indexOf(shown)
  const previous = at < 0 ? undefined : keys[at - 1]
  const next = at < 0 ? undefined : keys[at + 1]

  const show = (key: Key | undefined) => {
    if (key !== undefined) onShow(key)
  }

  const onKey = useLatest((event: KeyboardEvent) => {
    // A dialog over the viewer, such as Share, has the keys to itself.
    if (document.querySelector('dialog:modal')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      return onClose()
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).closest(OWN_KEYS) || ref.current?.querySelector('[data-zoomed]')) return
    event.preventDefault()
    show(event.key === 'ArrowLeft' ? previous : next)
  })

  // Not on the dialog: the focus falls to the page when the button that has it greys out at the last file.
  useLayoutEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event)
    document.addEventListener('keydown', listen)
    return () => document.removeEventListener('keydown', listen)
  }, [onKey])

  return createPortal(
    <dialog ref={ref} css={[viewerStyle, isDark && darkStyle]} aria-label={name}>
      <header css={headStyle}>
        <IconButton icon={X} label="Close" onClick={onClose} />
        <h2 css={nameStyle} title={name}>{name}</h2>
        <span css={countStyle}>{`${at + 1} of ${keys.length}`}</span>
        <div css={actionsStyle}>
          {info ? <IconButton icon={Info} label="Info" aria-pressed={hasInfo} onClick={() => setHasInfo(!hasInfo)} /> : null}
          {actions}
        </div>
      </header>
      <div css={mainStyle}>
        <div css={bodyStyle}>
          <IconButton css={edgeStyle} icon={ChevronLeft} label="Previous" disabled={previous === undefined} onClick={() => show(previous)} />
          <div>{children}</div>
          <IconButton css={edgeStyle} icon={ChevronRight} label="Next" disabled={next === undefined} onClick={() => show(next)} />
          {error ? <p role="alert" css={errorStyle}>{error}</p> : null}
        </div>
        {hasInfo && info ? <InfoPanel rows={info()} /> : null}
      </div>
    </dialog>,
    document.body,
  )
}

export default ViewerFrame
