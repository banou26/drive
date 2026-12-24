// One tab can see several accounts over its life, so nothing of one account's session may outlive a change of account.
import type { App } from '../../src/app/app'
import type { Session } from '../../src/app/session'
import type { Draft } from '../../src/domain/ops'
import type { Platform } from '../../src/platform/port'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createApp } from '../../src/app/app'
import { fknCopy, linkedOf } from '../../src/domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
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

const setup = (account: string | null = 'alice', server = createFakeServer()) => {
  const device = createFakePlatform(server, { account })
  const counts = { quota: 0, list: 0, puts: 0, all: 0, journals: 0, holds: 0 }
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
      put: (...args) => {
        counts.puts++
        return device.objects.put(...args)
      },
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
    flushDelay: 0,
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

/** Lets the two seconds go by after which a device removes what is gone. */
const skipAhead = () => vi.advanceTimersByTimeAsync(2_000)

afterEach(() => {
  vi.useRealTimers()
})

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
    expect(counts).toEqual({ quota: 1, list: 1, puts: 0, all: 2, journals: 1, holds: 1 })
    app.close()
  })

  test('what was restored on another device is not deleted for good, and the room is asked for once a deleted file is gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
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
    await skipAhead()
    await vi.waitFor(() => expect([counts.quota, server.objectUrls('alice')]).toEqual([2, []]))
    app.close()
  })

  /** A session with `a.txt` and `b.txt` in the folder `trip`, two files over one stored copy, and that copy's locator. */
  const twins = async (text = 'one') => {
    const rig = setup()
    const session = await rig.ready()
    const { replica: { backendId, ...replica }, key } = await session.backends().get(FKN_BACKEND)!.put(new Blob([text]))
    const copy: Draft[] = [
      { e: 'content', id: 'c-a', g: 'blob', v: { size: text.length, mime: 'text/plain', key } },
      { e: 'content', id: 'c-a', g: 'replica', k: backendId, v: replica },
      { e: 'file', id: 'b', g: 'body', v: { contentId: 'c-a', modifiedAt: 2 } },
    ]
    const second = file('b', 'b.txt', 'trip').filter(draft => draft.e === 'file' && draft.g !== 'body')
    await session.library.commit([...folder('trip'), ...file('a', 'a.txt', 'trip'), ...second, ...copy])
    return { ...rig, session, old: replica.locator }
  }
  const locatorIn = ({ library }: Session) => library.view().contents.get('c-a')?.replicas[0]?.locator

  test.for([
    ['by itself', (session: Session) => session.purge(['a'])],
    ['with the whole trash', (session: Session) => session.emptyTrash()],
  ] as const)('a shared file deleted for good %s leaves its link nothing to open, though another file has the same bytes', async ([, purge]) => {
    const { app, server, session, old } = await twins()
    await session.share('a')
    await session.actions.trash(['a'])
    await purge(session)
    await until(session.library, () => locatorIn(session) !== old)
    await vi.waitFor(() => expect(server.objectUrls('alice')).toEqual([locatorIn(session)]))
    app.close()
  })

  test('so does one that has been in the trash for 30 days, once the app starts', async () => {
    const { app, server, session, old } = await twins()
    await session.share('a')
    await session.actions.trash(['a'])
    app.close()
    await server.advance(31 * 24 * 60 * 60_000)
    const again = setup('alice', server)
    const next = await again.ready()
    await until(next.library, () => locatorIn(next) !== old)
    await vi.waitFor(() => expect(server.objectUrls('alice')).toEqual([locatorIn(next)]))
    again.app.close()
  })

  test('so does one on a full account, once the copies of other deleted files have made room', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const { app, server, session, old } = await twins('one '.repeat(10_000))
    const { replica: { backendId, ...replica } } = await session.backends().get(FKN_BACKEND)!.put(new Blob([new Uint8Array(50_000)]))
    await session.library.commit([...file('big'), { e: 'content', id: 'c-big', g: 'replica', k: backendId, v: replica }])
    await session.share('a')
    await server.setQuotaLimit(server.usedBytes('alice') + 20_000)
    await session.actions.trash(['a', 'big'])
    await session.emptyTrash()
    await skipAhead()
    await vi.waitFor(() => {
      expect(locatorIn(session)).not.toBe(old)
      expect(server.objectUrls('alice')).toEqual([locatorIn(session)])
    })
    app.close()
  })

  test('closing the tab would lose a link that is being made or stopped, and an upload', async () => {
    const { app, device, session } = await twins()
    expect(session.busy()).toBe(false)
    const steps = [
      () => session.shares.create('folder', 'trip'),
      () => session.shares.end([...session.library.view().shares.keys()][0]!),
      () => session.share('missing').catch(() => {}),
      () => session.share('a'),
      () => session.stopSharing('a'),
    ]
    for (const step of steps) {
      const release = device.hold('objects.put')
      const running = step()
      expect(session.busy()).toBe(true)
      release()
      await running
      await vi.waitFor(() => expect(session.busy()).toBe(false))
    }
    const release = device.hold('objects.put')
    session.uploads.add([{ file: new File(['x'], 'x.txt'), path: [] }], null)
    await vi.waitFor(() => expect([session.uploads.busy(), session.library.pending()]).toEqual([true, false]))
    expect(session.busy()).toBe(true)
    release()
    app.close()
  })

  test('a link made while another one ends lists the copies that stay', async () => {
    const { app, device, session, old } = await twins()
    const first = await session.shares.create('folder', 'trip')
    const release = device.hold('objects.put')
    const ending = session.shares.end(first)
    await until(session.library, () => session.library.view().shares.get(first)?.ending === true)
    await vi.waitFor(() => expect(session.library.pending()).toBe(false), 4_000)
    await new Promise(resolve => setTimeout(resolve, 20))
    const making = session.shares.create('folder', 'trip')
    release()
    await ending
    const second = await making
    expect(locatorIn(session)).not.toBe(old)
    expect(session.library.view().shares.get(second)?.exposed).toEqual([['c-a', locatorIn(session)]])
    app.close()
  })

  // What goes on by itself after a deletion would store each copy a second time.
  test('a link that is being ended is not ended a second time beside that', async () => {
    const { app, counts, device, session } = await twins()
    const id = await session.shares.create('folder', 'trip')
    await session.actions.trash(['b'])
    const release = device.hold('objects.put')
    const [before, ending] = [counts.puts, session.shares.end(id)]
    await vi.waitFor(() => expect(counts.puts).toBe(before + 1), 4_000)
    await session.purge(['b'])
    await new Promise(resolve => setTimeout(resolve, 20))
    release()
    await ending
    expect([counts.puts - before, session.library.view().shares.size]).toEqual([1, 0])
    app.close()
  })

  test('so does one made while a file stops being shared', async () => {
    const { app, device, session, old } = await twins()
    await session.share('a')
    const release = device.hold('objects.put')
    const stopping = session.stopSharing('a')
    const making = session.shares.create('folder', 'trip')
    await new Promise(resolve => setTimeout(resolve, 20))
    release()
    await stopping
    const id = await making
    expect(locatorIn(session)).not.toBe(old)
    expect(session.library.view().shares.get(id)?.exposed).toEqual([['c-a', locatorIn(session)]])
    app.close()
  })

  // Ending one stores every file of it again, which can take hours.
  test.for([['a file', false], ['a folder', true]] as const)('the link of %s stops to open at once while another one is still ending', async ([, inFolder]) => {
    const { app, device, server, session } = await twins()
    const { replica: { backendId, ...replica }, key } = await session.backends().get(FKN_BACKEND)!.put(new Blob(['two']))
    await session.library.commit([
      ...folder('other'), ...file('c', 'c.txt', 'other'),
      { e: 'content', id: 'c-c', g: 'blob', v: { size: 3, mime: 'text/plain', key } },
      { e: 'content', id: 'c-c', g: 'replica', k: backendId, v: replica },
      { e: 'content', id: 'c-c', g: 'omit', k: FKN_BACKEND, v: true },
    ])
    const first = await session.shares.create('folder', 'trip')
    const second = inFolder ? await session.shares.create('folder', 'other') : await session.share('c').then(() => '')
    const opens = () => {
      const view = session.library.view()
      const node = view.nodes.get('c')
      return view.shares.get(second)?.manifest.locator ?? (node && isFile(node) ? fknCopy(view, linkedOf(node))?.locator : undefined)
    }
    const locator = opens()
    expect(server.objectUrls('alice')).toContain(locator)
    device.hold('objects.put')
    void session.shares.end(first).catch(() => {})
    await until(session.library, () => session.library.view().shares.get(first)?.ending === true)
    await vi.waitFor(() => expect(session.library.pending()).toBe(false), 4_000)
    await new Promise(resolve => setTimeout(resolve, 20))
    void (inFolder ? session.shares.end(second) : session.stopSharing('c')).catch(() => {})
    await vi.waitFor(() => expect(server.objectUrls('alice')).not.toContain(locator))
    app.close()
  })

  test('a link to other files is made while a folder link is still ending', async () => {
    const { app, counts, device, session } = await twins()
    const { replica: { backendId, ...replica }, key } = await session.backends().get(FKN_BACKEND)!.put(new Blob(['two']))
    await session.library.commit([
      ...folder('other'), ...file('c', 'c.txt', 'other'),
      { e: 'content', id: 'c-c', g: 'blob', v: { size: 3, mime: 'text/plain', key } },
      { e: 'content', id: 'c-c', g: 'replica', k: backendId, v: replica },
    ])
    const first = await session.shares.create('folder', 'trip')
    const before = counts.puts
    const release = device.hold('objects.put')
    const ending = session.shares.end(first)
    await vi.waitFor(() => expect(counts.puts).toBe(before + 1), 4_000)
    // What is stored from here on goes through, but for the one that waits.
    device.hold('objects.put')()
    await session.shares.create('folder', 'other')
    expect(session.library.view().shares.get(first)?.ending).toBe(true)
    release()
    await ending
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
      flushDelay: 0,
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
      flushDelay: 0,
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
      flushDelay: 0,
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
      flushDelay: 0,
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
      flushDelay: 0,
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
