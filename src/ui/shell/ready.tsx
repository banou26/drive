import { useState } from 'react'

import { useApp, useLibrary, useSession } from '../context'
import Shell from './shell'
import SignedOut from './signed-out'
import StatusScreen from './status-screen'

const quietly = (work: Promise<unknown>) => work.catch(() => {})

/** What a signed-in account sees, by the state of its library. */
const Ready = () => {
  const app = useApp()
  const { library } = useSession()
  const { status } = useLibrary()
  const [opened, setOpened] = useState(false)
  if (status === 'ready' && !opened) setOpened(true)
  // Once the files were shown, a lock or a failed sync keeps them on screen with one line, so nothing in progress is dropped.
  if (opened && (status === 'locked' || status === 'unreachable' || status === 'loading')) return <Shell />
  switch (status) {
    case 'ready':
      return <Shell />
    case 'loading':
      return <StatusScreen line="Loading" delayed />
    case 'signed-out':
      return <SignedOut />
    case 'locked':
      return <StatusScreen line="Your storage is locked." action={{ label: 'Unlock', run: () => quietly(library.unlock()) }} />
    case 'retired':
      return (
        <StatusScreen
          line="These files were encrypted with a key that has been reset and can no longer be opened."
          action={{ label: 'Sign out', run: () => quietly(app.signOut()) }}
        />
      )
    case 'unsupported':
      return <StatusScreen line="This version is out of date." action={{ label: 'Reload', run: () => location.reload() }} />
    case 'unreachable':
      return <StatusScreen line="Storage cannot be reached." action={{ label: 'Try again', run: () => quietly(app.sync()) }} />
  }
}

export default Ready
