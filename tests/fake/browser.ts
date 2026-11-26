import type { Op } from '../../src/domain/ops'
import type { Platform, PlatformErrorCode } from '../../src/platform/port'
import type { FakeDeviceState, Member } from './platform'
import type { FakeServerState } from './server'

import { createClock, newWriterId } from '../../src/domain/clock'
import { FORMAT_VERSION, segmentPath } from '../../src/domain/ops'
import { encodeSegment } from '../../src/library/codec'
import { createFakePlatform } from './platform'
import { createFakeServer } from './server'

const DEFAULT_ACCOUNT = 'tester'
const SEED_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

/** `count` files at the root, `file-00001.txt` and up, as one log segment of a writer of their own. */
const seedOps = (count: number, now: number): { writer: string, ops: Op[] } => {
  const writer = newWriterId()
  const clock = createClock(writer)
  const ops: Op[] = []
  for (let index = 1; index <= count; index++) {
    const id = `seed-${index}`
    const contentId = `seed-c-${index}`
    const s = () => clock.next(now)
    ops.push(
      { s: s(), e: 'content', id: contentId, g: 'blob', v: { size: index, mime: 'text/plain', key: SEED_KEY } },
      { s: s(), e: 'file', id, g: 'born', v: now },
      { s: s(), e: 'file', id, g: 'name', v: `file-${String(index).padStart(5, '0')}.txt` },
      { s: s(), e: 'file', id, g: 'parent', v: null },
      { s: s(), e: 'file', id, g: 'body', v: { contentId, modifiedAt: now - index * 1_000 } },
    )
  }
  return { writer, ops }
}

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
      seed: async (count: number) => {
        const { writer, ops } = seedOps(count, server.time())
        const data = await encodeSegment({ v: FORMAT_VERSION, ops })
        server.account(current()).files.set(segmentPath(writer, 1), { data, updatedAt: server.stamp(), retired: false })
        await server.save()
      },
    },
  })
  return device
}
