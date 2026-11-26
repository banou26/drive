import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { platformContract } from './platform-contract'

platformContract('fake', () => {
  const server = createFakeServer()
  const device = createFakePlatform(server, { account: 'alice' })
  return {
    platform: device,
    controls: {
      signOut: device.signOut,
      switchAccount: device.switchAccount,
      setLocked: device.setLocked,
      setRetired: path => server.setRetired(device.currentAccount() ?? '', path),
      setQuotaLimit: server.setQuotaLimit,
      setHourlyCreates: server.setHourlyCreates,
      advance: server.advance,
      hold: device.hold,
      secondDevice: () => createFakePlatform(server, { account: 'alice' }),
      autoLogin: true,
    },
  }
})
