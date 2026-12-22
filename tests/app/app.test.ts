// One tab can see several accounts over its life, so nothing of one account's session may outlive a change of account.
import type { App } from '../../src/app/app'
import type { Platform } from '../../src/platform/port'

import { describe, expect, test, vi } from 'vite-plus/test'

import { createApp } from '../../src/app/app'
import { FKN_BACKEND } from '../../src/domain/types'
import { createLibrary } from '../../src/library/library'
import { platformError } from '../../src/platform/port'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { file, folder, tick, until } from '../library/helpers'
import { fakeMedia } from '../media/fake'

const untilApp = (app: App, check: () => boolean) =>
  new Promise<void>(resolve => {
    if (check()) return resolve()
    const stop = app.subscribe(() => {
      if (!check()) return
      stop()
      resolve()
    })
  })

const setup = (account: string | null = 'alice') => {
  const server = createFakeServer()
  const device = createFakePlatform(server, { account })
  const counts = { quota: 0, list: 0, all: 0, journals: 0, holds: 0 }
  let journaled = () => {}
  const collected = new Promise<void>(resolve => {
    journaled = resolve
  })
  const platform: Platform = {
    ...device,
    files: {
      ...device.files,
      quota: () => {
        counts.quota++
        return device.files.quota()
      },
    },
    objects: {
      ...device.objects,
      list: options => {
        counts.list++
        return device.objects.list(options)
      },
    },
  }
  const app = createApp(platform, {
    now: server.time,
    origin: 'https://drive.example',
    tabId: 'tab-a',
    presence: { hold: () => void counts.holds++, alive: async () => false },
    jobs: () => {
      counts.journals++
      const store = createMemoryJobStore()
      return {
        ...store,
        all: () => {
          if (++counts.all === 2) journaled()
          return store.all()
        },
      }
    },
    collectDelay: 0,
    save: async () => {},
    media: fakeMedia(),
  })
  const ready = async (previous: unknown = null) => {
    await untilApp(app, () => app.state().session !== null && app.state().session !== previous)
    const session = app.state().session!
    await until(session.library, () => session.library.status() === 'ready')
    return session
  }
  return { server, device, app, counts, collected, ready }
}

describe('the app', () => {
  test('starts signed out without an account and signs in', async () => {
    const { app, ready } = setup(null)
    await untilApp(app, () => app.state().phase === 'signed-out')
    expect(app.state().session).toBe(null)
    await app.signIn()
    expect(app.state().phase).toBe('ready')
    expect((await ready()).account.name).toBe('fake')
    app.close()
  })

  test('signing out closes the session', async () => {
    const { app, device, ready } = setup()
    const session = await ready()
    expect(app.state().phase).toBe('ready')
    await device.signOut()
    await untilApp(app, () => app.state().phase === 'signed-out')
    expect(app.state().session).toBe(null)
    await expect(session.library.commit(folder('late'))).rejects.toThrow('closed')
    app.close()
  })

  test('switching accounts gives a new library that never shows the first account', async () => {
    const { app, device, ready } = setup()
    const first = await ready()
    await first.library.commit(folder('mine', 'Alice only'))
    let leaked = 0
    let second: NonNullable<ReturnType<App['state']>['session']> | null = null
    const stop = app.subscribe(() => {
      const session = app.state().session
      if (!session || session === first || second) return
      second = session
      if (session.library.view().nodes.size > 0) leaked++
      session.library.subscribe(() => {
        if (session.library.view().nodes.has('mine')) leaked++
      })
    })
    await device.switchAccount('bob')
    const next = await ready(first)
    stop()
    expect(next).toBe(second)
    expect(next).not.toBe(first)
    expect(next.account.name).toBe('bob')
    expect(next.library).not.toBe(first.library)
    expect(next.library.libraryId()).not.toBe(first.library.libraryId())
    expect(next.library.view().nodes.has('mine')).toBe(false)
    expect(leaked).toBe(0)
    await expect(first.library.commit(folder('late'))).rejects.toThrow('closed')
    app.close()
  })

  test('the start tasks run once across several syncs', async () => {
    const { app, counts, collected, ready } = setup()
    const session = await ready()
    await collected
    await app.sync()
    await app.sync()
    await session.library.sync()
    expect(counts).toEqual({ quota: 1, list: 1, all: 2, journals: 1, holds: 1 })
    app.close()
  })

  test('what was restored on another device is not deleted for good, and the room is asked for once a deleted file is gone', async () => {
    const { app, server, counts, ready } = setup()
    const session = await ready()
    const { replica: { backendId, ...replica } } = await session.backends().get(FKN_BACKEND)!.put(new Blob(['one']))
    await session.library.commit([
      ...folder('restored'),
      { e: 'folder', id: 'restored', g: 'trash', v: 1 },
      ...file('f1'),
      { e: 'content', id: 'c-f1', g: 'replica', k: backendId, v: replica },
      { e: 'file', id: 'f1', g: 'trash', v: 1 },
    ])
    const away = createLibrary({ files: createFakePlatform(server, { account: 'alice' }).files, now: server.time, flushDelay: 0 })
    await away.sync()
    await away.commit([{ e: 'folder', id: 'restored', g: 'trash', v: null }])
    away.close()
    await session.purge(['restored', 'f1'])
    expect([...session.library.view().nodes.keys()]).toEqual(['restored'])
    expect(counts.quota).toBe(1)
    await vi.waitFor(() => expect([counts.quota, server.objectUrls('alice')]).toEqual([2, []]), 4_000)
    app.close()
  })

  test('an account change to the same name keeps the session', async () => {
    const { app, device, ready } = setup()
    const session = await ready()
    await device.signIn('alice')
    await app.sync()
    expect(app.state().session).toBe(session)
    app.close()
  })

  test('initial boot starts files.list before account.info settles and reuses it cleanly', async () => {
    const server = createFakeServer()
    const device = createFakePlatform(server, { account: 'alice' })
    const setupLib = createFakePlatform(server, { account: 'alice' })
    const seedApp = createApp(setupLib, {
      now: server.time,
      origin: 'https://drive.example',
      tabId: 'seed',
      presence: { hold: () => {}, alive: async () => false },
      jobs: () => createMemoryJobStore(),
      collectDelay: 0,
      save: async () => {},
      media: fakeMedia(),
    })
    await untilApp(seedApp, () => seedApp.state().session !== null)
    const seedSession = seedApp.state().session!
    await until(seedSession.library, () => seedSession.library.status() === 'ready')
    await seedSession.library.commit(folder('early'))
    seedApp.close()

    let releaseInfo = () => {}
    let arriveInfo = () => {}
    const infoArrived = new Promise<void>(resolve => {
      arriveInfo = resolve
    })
    const infoHeld = new Promise<void>(resolve => {
      releaseInfo = resolve
    })
    let accountResolved = false
    let fileListBeforeAccount = false
    let fileLists = 0

    const platform: Platform = {
      ...device,
      account: {
        ...device.account,
        info: async () => {
          arriveInfo()
          await infoHeld
          accountResolved = true
          return device.account.info()
        },
      },
      files: {
        ...device.files,
        list: () => {
          fileLists++
          if (!accountResolved) fileListBeforeAccount = true
          return device.files.list()
        },
      },
    }

    const app = createApp(platform, {
      now: server.time,
      origin: 'https://drive.example',
      tabId: 'tab-boot',
      presence: { hold: () => {}, alive: async () => false },
      jobs: () => createMemoryJobStore(),
      collectDelay: 0,
      save: async () => {},
      media: fakeMedia(),
    })

    await infoArrived
    await tick()
    expect(fileListBeforeAccount).toBe(true)
    expect(fileLists).toBe(1)

    releaseInfo()
    await untilApp(app, () => app.state().session !== null)
    const session = app.state().session!
    await until(session.library, () => session.library.status() === 'ready')
    expect(fileLists).toBe(1)
    expect(session.library.view().nodes.size).toBe(1)
    app.close()
  })

  test('initial boot discards prefetched files.list if account switches before account.info resolves', async () => {
    const server = createFakeServer()
    const device = createFakePlatform(server, { account: 'alice' })
    let releaseFirst = () => {}
    let arriveFirst = () => {}
    const firstArrived = new Promise<void>(resolve => {
      arriveFirst = resolve
    })
    const firstHeld = new Promise<void>(resolve => {
      releaseFirst = resolve
    })
    let infoCalls = 0
    let fileLists = 0
    let aliceAccountCalls = 0

    const platform: Platform = {
      ...device,
      account: {
        ...device.account,
        info: async () => {
          infoCalls++
          if (infoCalls === 1) {
            arriveFirst()
            await firstHeld
          }
          aliceAccountCalls++
          return device.account.info()
        },
      },
      files: {
        ...device.files,
        list: () => {
          fileLists++
          return device.files.list()
        },
      },
    }

    const app = createApp(platform, {
      now: server.time,
      origin: 'https://drive.example',
      tabId: 'tab-switch',
      presence: { hold: () => {}, alive: async () => false },
      jobs: () => createMemoryJobStore(),
      collectDelay: 0,
      save: async () => {},
      media: fakeMedia(),
    })

    await firstArrived
    await device.switchAccount('bob')
    releaseFirst()
    await untilApp(app, () => app.state().session?.account.name === 'bob')
    const session = app.state().session!
    await until(session.library, () => session.library.status() === 'ready')
    expect(aliceAccountCalls).toBeGreaterThanOrEqual(1)
    expect(fileLists).toBe(2)
    app.close()
  })

  test('initial boot falls back to files.list when prefetched list rejects before account.info settles', async () => {
    const server = createFakeServer()
    const device = createFakePlatform(server, { account: 'alice' })
    const setupLib = createFakePlatform(server, { account: 'alice' })
    const seedApp = createApp(setupLib, {
      now: server.time,
      origin: 'https://drive.example',
      tabId: 'seed',
      presence: { hold: () => {}, alive: async () => false },
      jobs: () => createMemoryJobStore(),
      collectDelay: 0,
      save: async () => {},
      media: fakeMedia(),
    })
    await untilApp(seedApp, () => seedApp.state().session !== null)
    const seedSession = seedApp.state().session!
    await until(seedSession.library, () => seedSession.library.status() === 'ready')
    await seedSession.library.commit(folder('early'))
    seedApp.close()

    let releaseInfo = () => {}
    let arriveInfo = () => {}
    const infoArrived = new Promise<void>(resolve => {
      arriveInfo = resolve
    })
    const infoHeld = new Promise<void>(resolve => {
      releaseInfo = resolve
    })
    let fileLists = 0

    const platform: Platform = {
      ...device,
      account: {
        ...device.account,
        info: async () => {
          arriveInfo()
          await infoHeld
          return device.account.info()
        },
      },
      files: {
        ...device.files,
        list: () => {
          fileLists++
          if (fileLists === 1) return Promise.reject(platformError('not-connected', 'No session yet.'))
          return device.files.list()
        },
      },
    }

    const app = createApp(platform, {
      now: server.time,
      origin: 'https://drive.example',
      tabId: 'tab-fallback',
      presence: { hold: () => {}, alive: async () => false },
      jobs: () => createMemoryJobStore(),
      collectDelay: 0,
      save: async () => {},
      media: fakeMedia(),
    })

    await infoArrived
    await tick()
    expect(fileLists).toBe(1)

    releaseInfo()
    await untilApp(app, () => app.state().session !== null)
    const session = app.state().session!
    await until(session.library, () => session.library.status() === 'ready')
    expect(fileLists).toBe(2)
    expect(session.library.status()).toBe('ready')
    expect(session.library.view().nodes.size).toBe(1)
    app.close()
  })
})
