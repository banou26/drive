import { useState } from 'react'

import Button from './button'
import Dialog, { dialogActions, dialogError } from './dialog'
import { messageOf } from './message'

type Props = { title: string, sentence: string, confirm: string, onConfirm: () => Promise<unknown>, onClose: () => void }

/** One sentence before something that cannot be undone. It closes once `onConfirm` resolves, and shows what that rejects with. */
const ConfirmDialog = ({ title, sentence, confirm, onConfirm, onClose }: Props) => {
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

  return (
    <Dialog title={title} onClose={onClose}>
      <p css={{ margin: 0, fontSize: 14 }}>{sentence}</p>
      {error ? <p role="alert" css={dialogError}>{error}</p> : null}
      <div css={dialogActions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="danger" disabled={busy} onClick={() => void run()}>{confirm}</Button>
      </div>
    </Dialog>
  )
}

export default ConfirmDialog
