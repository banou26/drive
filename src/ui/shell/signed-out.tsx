import { site, SITE_NAME } from '../../site'
import { useApp } from '../context'
import StatusScreen from './status-screen'

const SignedOut = () => {
  const app = useApp()
  return <StatusScreen title={SITE_NAME[site]} action={{ label: 'Sign in', run: () => app.signIn().catch(() => {}) }} privacy />
}

export default SignedOut
