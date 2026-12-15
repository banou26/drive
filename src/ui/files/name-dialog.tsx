import { useRef, useState } from 'react'

import { validName } from '../../app/actions'
import Button from '../shared/button'
import Dialog, { dialogActions, dialogError, dialogField } from '../shared/dialog'
import { applied, messageOf } from '../shared/message'

type Props = {
  title: string
  submit: string
  initial: string
  /** How much of `initial` starts selected. */
  selected: number
  onSave: (name: string) => Promise<unknown>
  /** Wait for the command result when the caller needs the assigned folder ID. */
  waitForSave?: boolean
  onClose: () => void
}

/** One name field, checked with `validName` before `onSave` runs. */
const NameDialog = ({ title, submit, initial, selected, onSave, waitForSave, onClose }: Props) => {
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (validName(name) === null) return setError('That name cannot be used.')
    setBusy(true)
    try {
      const work = onSave(name)
      await (waitForSave ? work : applied(work))
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      onOpen={() => {
        input.current?.focus()
        input.current?.setSelectionRange(0, selected)
      }}
    >
      <form
        onSubmit={event => {
          event.preventDefault()
          void save()
        }}
      >
        <input
          ref={input}
          css={dialogField}
          aria-label="Name"
          aria-invalid={error !== null}
          aria-describedby={error ? 'name-error' : undefined}
          value={name}
          onInput={event => {
            setName(event.currentTarget.value)
            setError(null)
          }}
        />
        {error ? <p id="name-error" role="alert" css={dialogError}>{error}</p> : null}
        <div css={dialogActions}>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !name.trim()}>{submit}</Button>
        </div>
      </form>
    </Dialog>
  )
}

export default NameDialog
