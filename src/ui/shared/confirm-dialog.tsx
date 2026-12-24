import { useState } from 'react'

import Button from './button'
import Dialog, { dialogActions, dialogError } from './dialog'
import { messageOf } from './message'

type Props = { title: string, sentence: string, confirm: string, kind?: 'danger' | 'primary', onConfirm: () => Promise<unknown>, onClose: () => void }

/**
 * One sentence before something that cannot be undone, or of which a person should know how much it is. It closes once
 * `onConfirm` resolves, and shows what that rejects with. Until then it stays, since closing it would stop nothing.
 */
const ConfirmDialog = ({ title, sentence, confirm, kind = 'danger', onConfirm, onClose }: Props) => {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async () => {
    setBusy(true)
    try {
      await onConfirm()
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
      setBusy(false)
    }
  }

  const close = () => {
    if (!busy) onClose()
  }

  return (
    <Dialog title={title} onClose={close}>
      <p css={{ margin: 0, fontSize: 14 }}>{sentence}</p>
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        <Button disabled={busy} onClick={close}>Cancel</Button>
        <Button kind={kind} disabled={busy} onClick={() => void run()}>{confirm}</Button>
      </div>
    </Dialog>
  )
}

export default ConfirmDialog
