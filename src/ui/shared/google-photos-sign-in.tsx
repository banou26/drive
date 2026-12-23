import type { SignInOutcome } from '../../platform/port'

import { useState } from 'react'

import { useSession } from '../context'
import { signInLine } from '../storage/describe'
import Button from './button'

type Props = { label?: string, primary?: boolean, signIn: () => Promise<SignInOutcome> }

/** Signs in through `signIn`, called first thing in the click, and says so when that did not go through. */
export const SignInButton = ({ label = 'Sign in', primary, signIn }: Props) => {
  const [signing, setSigning] = useState(false)
  const [line, setLine] = useState<string | null>(null)

  const open = () => {
    const opening = signIn()
    setLine(null)
    setSigning(true)
    void opening.then(signInLine, () => signInLine('failed')).then(next => {
      setSigning(false)
      setLine(next)
    })
  }

  return (
    <>
      <Button kind={primary ? 'primary' : 'default'} disabled={signing} onClick={open}>{signing ? 'Signing in' : label}</Button>
      {line ? <p role="status" css={{ margin: 0 }}>{line}</p> : null}
    </>
  )
}

/** Signs in to Google Photos, and says so when that did not go through. */
const GooglePhotosSignIn = ({ primary }: Pick<Props, 'primary'>) => {
  const session = useSession()
  return <SignInButton primary={primary} signIn={() => session.googlePhotos()?.signIn() ?? Promise.resolve('unsupported')} />
}

export default GooglePhotosSignIn
