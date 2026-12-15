import { site, SITE_NAME } from '../../site'
import { useApp } from '../context'
import StatusScreen from './status-screen'

const SignedOut = () => {
  const app = useApp()
  return (
    <StatusScreen
      title={SITE_NAME[site]}
      line={site === 'photos' ? 'Your encrypted photo library' : 'Your encrypted files and photos'}
      action={{ label: 'Sign in with FKN', run: () => app.signIn().catch(() => {}) }}
      privacy
    />
  )
}

export default SignedOut
