import type { Platform, PlatformErrorCode } from '../../src/platform/port'
import type { FakeDeviceState, Member } from './platform'
import type { FakeServerState } from './server'

import { createFakePlatform } from './platform'
import { createFakeServer } from './server'

const DEFAULT_ACCOUNT = 'tester'

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

const openDb = (): Promise<IDBDatabase> => {
  const req = indexedDB.open('drive-fake', 1)
  req.onupgradeneeded = () => req.result.createObjectStore('state')
  return request(req)
}

const store = (db: IDBDatabase, mode: IDBTransactionMode) => db.transaction('state', mode).objectStore('state')

export const createBrowserPlatform = async (): Promise<Platform> => {
  const db = await openDb()
  const serverState = await request<FakeServerState | undefined>(store(db, 'readonly').get('server'))
  const deviceState = await request<FakeDeviceState | undefined>(store(db, 'readonly').get('device'))
  const server = createFakeServer({
    state: serverState,
    persist: async state => {
      await request(store(db, 'readwrite').put(state, 'server'))
    },
  })
  const device = createFakePlatform(server, {
    account: deviceState ? deviceState.account : DEFAULT_ACCOUNT,
    lastAccount: deviceState?.lastAccount,
    locked: deviceState?.locked,
    persist: async state => {
      await request(store(db, 'readwrite').put(state, 'device'))
    },
  })
  const current = () => device.currentAccount() ?? DEFAULT_ACCOUNT
  Object.assign(globalThis, {
    __driveFake: {
      signIn: device.signIn,
      signOut: device.signOut,
      switchAccount: device.switchAccount,
      setLocked: device.setLocked,
      setRetired: (path: string) => server.setRetired(current(), path),
      setQuotaLimit: server.setQuotaLimit,
      setObjectCap: server.setObjectCap,
      setHourlyCreates: server.setHourlyCreates,
      failNext: (member: Member, code: PlatformErrorCode) => device.failNext(member, code),
      hold: device.hold,
      advance: server.advance,
      filePaths: () => server.filePaths(current()),
      objectUrls: () => server.objectUrls(current()),
    },
  })
  return device
}
