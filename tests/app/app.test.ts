// One tab can see several accounts over its life, so nothing of one account's session may outlive a change of account.
import type { App } from '../../src/app/app'
import type { Platform } from '../../src/platform/port'

import { describe, expect, test } from 'vite-plus/test'

import { createApp } from '../../src/app/app'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createFakePlatform } from '../fake/platform'
import { createFakeServer } from '../fake/server'
import { folder, until } from '../library/helpers'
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

  test('an account change to the same name keeps the session', async () => {
    const { app, device, ready } = setup()
    const session = await ready()
    await device.signIn('alice')
    await app.sync()
    expect(app.state().session).toBe(session)
    app.close()
  })
})
