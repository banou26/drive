import { useEffect } from 'react'
import { useLocation } from 'wouter'

import { watchPendingLaunch } from './shell/launch-queue'
import { SessionContext, useAppState } from './context'
import PrivacyPage from './privacy/privacy-page'
import Ready from './shell/ready'
import SignedOut from './shell/signed-out'
import StatusScreen from './shell/status-screen'

const Root = () => {
  const [path, navigate] = useLocation()
  const state = useAppState()
  useEffect(() => {
    if (path !== '/privacy' || !window.launchQueue) return
    return watchPendingLaunch(window.launchQueue, () => navigate('/', { replace: true }))
  }, [path, navigate])
  if (path === '/privacy') return <PrivacyPage />
  if (state.phase === 'loading') return <StatusScreen line="Loading" delayed />
  if (state.phase === 'unreachable') return <StatusScreen line="FKN cannot be reached." />
  if (!state.session) return <SignedOut />
  return (
    <SessionContext.Provider value={state.session}>
      <Ready key={state.session.account.id ?? state.session.account.name} />
    </SessionContext.Provider>
  )
}

export default Root
