import { showModal } from '@banou/ponyfill/dialog'
import { useLayoutEffect, useRef } from 'react'

/**
 * For a `<dialog>` that is open for as long as it is mounted, with the app behind it out of reach. The focus goes back to
 * what had it before. One that fills the window is a `cover`: it stays out of the browser's top layer, over which nothing
 * that FKN asks the person could be drawn, and hears no `cancel`.
 */
export const useModal = (kind: 'dialog' | 'cover' = 'dialog') => {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    const app = document.getElementById('drive-root')
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (kind === 'cover') {
      app?.toggleAttribute('inert', true)
      dialog?.show()
    } else if (dialog) {
      showModal(dialog)
    }
    return () => {
      dialog?.close()
      if (kind === 'cover') app?.toggleAttribute('inert', false)
      if (opener?.isConnected) opener.focus()
    }
  }, [kind])
  return ref
}
