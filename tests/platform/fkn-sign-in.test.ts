// The sign-in window goes through @banou/fkn-3p-auth, which must open it on the click itself, ask for everything on one
// card as it opens, run nothing on the sign-in pages, and turn every way the window can end into one outcome. This runs
// the real package against a mocked @fkn/lib, so what reaches attachFrame and the window is what the app would send.
import type { SiteProvider } from '../../src/backends/site/agent'
import type { SignInRequest } from '../../src/platform/port'

import { GOOGLE_REJECTED_BROWSER_SELECTORS as REJECTED } from '@banou/fkn-3p-auth/google'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { GOOGLE_DRIVE } from '../../src/backends/site/google'
import { ONEDRIVE } from '../../src/backends/site/onedrive'
import { createSeen, createSiteSession } from '../../src/backends/site/session'

const named = (name: string, fields: object = {}) => Object.assign(new Error(name), { name }, fields)

const lib = vi.hoisted(() => ({
  attachFrame: vi.fn(),
  isLocatorInvalid: (error: unknown) => (error as { name?: string } | null)?.name === 'LocatorInvalidError',
  isLocatorUnsupported: (error: unknown) => (error as { name?: string } | null)?.name === 'LocatorUnsupportedError',
  isPermissionDenied: (error: unknown) => (error as { name?: string } | null)?.name === 'PermissionDeniedError',
}))

const socialLib = vi.hoisted(() => ({ share: vi.fn() }))
const extension = vi.hoisted(() => ({
  isExtensionExposed: () => false,
  readExtensionHandshake: vi.fn(),
  requestBackgroundRun: vi.fn(),
  getBackgroundRun: vi.fn(),
  stopBackgroundRun: vi.fn(),
}))

vi.mock('@fkn/lib', () => lib)
vi.mock('@banou/social', () => ({ social: socialLib }))
vi.mock('@fkn/lib/account', () => ({}))
vi.mock('@fkn/lib/cloud/fetch', () => ({ fetch: () => Promise.reject(new Error('unused')) }))
vi.mock('@fkn/lib/cloud/fs', () => ({}))
vi.mock('@fkn/lib/extension', () => extension)
vi.mock('@fkn/lib/storage', () => ({}))

/** A window as `attachFrame({ window })` resolves it, driven by `state.signedIn`, `state.rejected`, and `emitDocument()`, with every call recorded. */
const fakeWindow = (backend: 'cloud' | 'extension' = 'cloud') => {
  let end = () => {}
  const closed = new Promise<void>(resolve => {
    end = resolve
  })
  const docListeners = new Set<(event: { origin: string }) => void>()
  const state = {
    signedIn: false,
    rejected: false,
    clicks: [] as string[],
    clickReasons: [] as Array<string | undefined>,
    read: [] as string[],
    styles: [] as string[],
  }
  const matches = (selector: string) =>
    (state.signedIn && [REQUEST.signedIn, GOOGLE.signedIn, ONEDRIVE_REQUEST.signedIn].includes(selector)) ||
    (state.rejected && (selector === REJECTED.marker || selector === REJECTED.retry))
  const frame = {
    backend: () => backend,
    closed,
    close: vi.fn(async () => end()),
    on: vi.fn((type: string, listener: (event: { origin: string }) => void, opts?: { signal?: AbortSignal }) => {
      if (type !== 'document') return
      docListeners.add(listener)
      opts?.signal?.addEventListener('abort', () => docListeners.delete(listener), { once: true })
    }),
    goto: vi.fn(async () => {}),
    evaluate: vi.fn(async () => true),
    addStyleTag: vi.fn(async ({ content }: { content: string }) => {
      state.styles.push(content)
    }),
    locator: vi.fn((selector: string) => {
      const chain = {
        first: () => chain,
        count: async () => {
          state.read.push(selector)
          return matches(selector) ? 1 : 0
        },
        click: async (options?: { reason?: string }) => {
          state.clicks.push(selector)
          state.clickReasons.push(options?.reason)
        },
      }
      return chain
    }),
  }
  const emitDocument = (origin: string) => {
    for (const listener of docListeners) listener({ origin })
  }
  return { frame, state, end, emitDocument }
}

const REASON = 'Keep your files there'

const CLICKS = { category: 'interaction', reason: 'Help navigate Google sign-in steps' }

const CODE = { category: 'evaluation', reason: REASON }

const REQUEST: SignInRequest = { id: 'memory', url: 'https://files.example.test/sign-in', domains: ['files.example.test'], jar: 'persistent', signedIn: '#account', reason: REASON }

const requestOf = (provider: SiteProvider, jar: SignInRequest['jar']): SignInRequest => ({
  id: provider.id,
  url: provider.signInUrl,
  domains: provider.domains,
  jar,
  signedIn: provider.signedIn,
  reason: REASON,
  ...(provider.signInWith ? { with: provider.signInWith } : {}),
})

const GOOGLE = requestOf(GOOGLE_DRIVE, 'native')
const GOOGLE_PERSISTENT = requestOf(GOOGLE_DRIVE, 'persistent')
const ONEDRIVE_REQUEST = requestOf(ONEDRIVE, 'persistent')

/** A platform from a fresh copy of the module, so the library starts unloaded. */
const platform = async () => (await import('../../src/platform/fkn')).createFknPlatform()

/** A platform whose library has loaded. */
const warmed = async () => {
  const made = await platform()
  made.frames.warm()
  await vi.dynamicImportSettled()
  return made
}

const site = async (provider: SiteProvider) => createSiteSession({
  frames: (await warmed()).frames,
  mount: () => ({ remove: () => {} }) as HTMLIFrameElement,
  provider,
  config: { jar: 'persistent', folder: 'Drive' },
  seen: createSeen(false),
})

beforeEach(() => {
  vi.resetModules()
  lib.attachFrame.mockReset()
  socialLib.share.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('only a current extension that lists backgroundRun can be asked, on the press itself', async () => {
  const { background } = await platform()
  for (const handshake of [
    { status: 'absent' },
    { status: 'outdated', operations: ['backgroundRun'] },
    { status: 'ok', operations: null },
    { status: 'ok', operations: ['fetch'] },
  ]) {
    extension.readExtensionHandshake.mockReturnValueOnce(handshake)
    expect(background.supported()).toBe(false)
  }
  extension.readExtensionHandshake.mockReturnValueOnce({ status: 'ok', operations: ['backgroundRun'] })
  expect(background.supported()).toBe(true)
  expect(extension.requestBackgroundRun).not.toHaveBeenCalled()
  extension.requestBackgroundRun.mockResolvedValue('granted')
  const answer = background.start('Keep uploading')
  expect(extension.requestBackgroundRun).toHaveBeenCalledWith({ reason: 'Keep uploading' })
  expect(await answer).toBe('granted')
  extension.getBackgroundRun.mockResolvedValue(false)
  expect(await background.running()).toBe(false)
  await background.stop()
  expect(extension.stopBackgroundRun).toHaveBeenCalledTimes(1)
})

describe('before the library has loaded', () => {
  test('a sign-in answers not-ready, opens nothing, and starts the load so the next click opens the window', async () => {
    const made = await platform()
    expect(await made.frames.signIn(REQUEST)).toBe('not-ready')
    expect(lib.attachFrame).not.toHaveBeenCalled()
    await vi.dynamicImportSettled()
    lib.attachFrame.mockResolvedValue(fakeWindow().frame)
    void made.frames.signIn(REQUEST)
    expect(lib.attachFrame).toHaveBeenCalledTimes(1)
  })
})

describe('once the library has loaded', () => {
  test('attachFrame runs inside signIn itself, with a window, the request\'s domains, its jar and what it asks for', async () => {
    const made = await warmed()
    const { frame } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(REQUEST)
    expect(lib.attachFrame).toHaveBeenCalledTimes(1)
    expect(lib.attachFrame.mock.calls[0]?.[0]).toEqual({ window: {}, domains: REQUEST.domains, cookies: 'persistent', permissions: [CODE] })
    void signing
  })

  test('the plain adapter goes to the sign-in url and only counts the selector, which needs no yes', async () => {
    const made = await warmed()
    const { frame, state } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(REQUEST)
    await vi.advanceTimersByTimeAsync(2_500)
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await signing).toBe('authed')
    expect(frame.goto).toHaveBeenCalledWith(REQUEST.url, expect.objectContaining({ waitUntil: 'commit' }))
    expect([...new Set(state.read)]).toEqual(['#account'])
    expect([frame.evaluate.mock.calls.length, frame.addStyleTag.mock.calls.length, state.clicks]).toEqual([0, 0, []])
    expect(frame.close).toHaveBeenCalled()
  })

  test('Google\'s adapter asks for its clicks and for Drive\'s code at once, clicks no login link, and keeps native with no fallback', async () => {
    const made = await warmed()
    const { frame, state, emitDocument } = fakeWindow('extension')
    frame.goto.mockImplementationOnce(async () => emitDocument(new URL(GOOGLE.url).origin))
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(GOOGLE)
    expect(lib.attachFrame.mock.calls[0]?.[0]).toEqual({ window: {}, domains: GOOGLE.domains, cookies: 'native', permissions: [CLICKS, CODE] })
    await vi.advanceTimersByTimeAsync(3_500)
    expect(state.clicks).toEqual([])
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await signing).toBe('authed')
    expect(frame.goto).toHaveBeenCalledWith(GOOGLE.url, expect.anything())
    expect([...new Set(state.read)]).toEqual([GOOGLE.signedIn])
    expect(frame.addStyleTag).not.toHaveBeenCalled()
    expect(frame.evaluate).not.toHaveBeenCalled()

    lib.attachFrame.mockReset()
    lib.attachFrame.mockRejectedValue(named('ExtensionOperationUnsupportedError', { operation: 'attachWindow' }))
    expect(await made.frames.signIn(GOOGLE)).toBe('unsupported')
    expect(lib.attachFrame).toHaveBeenCalledTimes(1)
  })

  test('a window that ends before the person is signed in is closed', async () => {
    const made = await warmed()
    const { frame, end } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(REQUEST)
    await vi.advanceTimersByTimeAsync(1_500)
    end()
    await vi.advanceTimersByTimeAsync(10)
    expect(await signing).toBe('closed')
  })

  test.for([GOOGLE_DRIVE, ONEDRIVE])('closing $name before the window connects asks for no further permissions', async provider => {
    const session = await site(provider)
    lib.attachFrame.mockRejectedValue(named('LocatorUnsupportedError'))
    expect(await session.signIn()).toBe('closed')
    expect(lib.attachFrame).toHaveBeenCalledTimes(1)
    expect(session.status()).toBe('signed-out')
    session.close()
  })

  test.for([
    ['blocked', named('FrameWindowBlockedError')],
    ['failed', named('LocatorUnsupportedError', { operation: 'storageState' })],
    ['unsupported', named('ExtensionOperationUnsupportedError', { operation: 'attachWindow' })],
    ['unsupported', named('ExtensionOutdatedError')],
    ['unsupported', named('FrameWindowRefusedError', { reason: 'jar-unreachable' })],
    ['failed', named('TypeError')],
  ] as const)('an attach that rejects %s answers it', async ([outcome, error]) => {
    const made = await warmed()
    lib.attachFrame.mockRejectedValue(error)
    expect(await made.frames.signIn(REQUEST)).toBe(outcome)
  })

  test('a goto that rejects is failed, and the window is closed', async () => {
    const made = await warmed()
    const { frame } = fakeWindow()
    frame.goto.mockRejectedValue(new Error('the sign-in page did not load'))
    lib.attachFrame.mockResolvedValue(frame)
    expect(await made.frames.signIn(REQUEST)).toBe('failed')
    expect(frame.close).toHaveBeenCalled()
  })

  test('Google hides the rejected-browser screen on persistent cloud sign-in, clicks Try again, and finishes', async () => {
    const made = await warmed()
    const { frame, state, emitDocument } = fakeWindow()
    frame.goto.mockImplementationOnce(async () => {
      state.rejected = true
      emitDocument('https://accounts.google.com')
    })
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(GOOGLE_PERSISTENT)
    await vi.advanceTimersByTimeAsync(10)
    expect(state.styles).toHaveLength(1)
    expect(state.styles[0]).toContain(REJECTED.marker)
    expect(state.styles[0]).toContain('opacity: 0 !important')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.read).toEqual(expect.arrayContaining([REJECTED.marker, REJECTED.retry]))
    expect(state.clicks).toEqual([REJECTED.retry])
    expect(state.clickReasons).toEqual(['Help navigate Google sign-in steps'])
    state.rejected = false
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await signing).toBe('authed')
    expect(frame.evaluate).not.toHaveBeenCalled()
    expect(frame.close).toHaveBeenCalled()
  })

  test('Google stops retrying rejected-browser after two clicks and reveals the same document once past cooldown', async () => {
    const made = await warmed()
    const { frame, state, end, emitDocument } = fakeWindow()
    frame.goto.mockImplementationOnce(async () => {
      state.rejected = true
      emitDocument('https://accounts.google.com')
    })
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(GOOGLE_PERSISTENT)
    await vi.advanceTimersByTimeAsync(1_010)
    expect(state.clicks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(state.clicks).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(state.clicks).toEqual([REJECTED.retry, REJECTED.retry])
    expect(state.styles).toHaveLength(2)
    expect(state.styles[0]).toContain('opacity: 0 !important')
    expect(state.styles[1]).toContain('opacity: 1 !important')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(state.clicks).toHaveLength(2)
    expect(state.styles).toHaveLength(2)
    end()
    await vi.advanceTimersByTimeAsync(10)
    expect(await signing).toBe('closed')
  })

  test('Google hides each rejected document up to two retries and leaves the post-cap document unhidden', async () => {
    const made = await warmed()
    const { frame, state, end, emitDocument } = fakeWindow()
    // Other sign-in styles can still apply to later documents.
    const rejectedStyles = () => state.styles.filter(style => style.includes(REJECTED.marker))
    frame.goto.mockImplementationOnce(async () => {
      state.rejected = true
      emitDocument('https://accounts.google.com')
    })
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(GOOGLE_PERSISTENT)
    await vi.advanceTimersByTimeAsync(1_010)
    expect(state.clicks).toHaveLength(1)
    expect(rejectedStyles()).toHaveLength(1)
    expect(rejectedStyles()[0]).toContain('opacity: 0 !important')
    emitDocument('https://accounts.google.com')
    await vi.advanceTimersByTimeAsync(10)
    expect(rejectedStyles()).toHaveLength(2)
    expect(rejectedStyles()[1]).toContain('opacity: 0 !important')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(state.clicks).toHaveLength(2)
    emitDocument('https://accounts.google.com')
    await vi.advanceTimersByTimeAsync(10)
    expect(rejectedStyles()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(state.clicks).toEqual([REJECTED.retry, REJECTED.retry])
    expect(rejectedStyles()).toHaveLength(2)
    end()
    await vi.advanceTimersByTimeAsync(10)
    expect(await signing).toBe('closed')
  })

  test('OneDrive opens with persistent cookies and all provider domains, asks for Drive\'s code alone, and styles, runs and clicks nothing', async () => {
    const made = await warmed()
    const { frame, state } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(ONEDRIVE_REQUEST)
    expect(lib.attachFrame.mock.calls[0]?.[0]).toEqual({
      window: {},
      domains: ONEDRIVE.domains,
      cookies: 'persistent',
      permissions: [CODE],
    })
    await vi.advanceTimersByTimeAsync(1_500)
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await signing).toBe('authed')
    expect(frame.goto).toHaveBeenCalledWith(ONEDRIVE.signInUrl, expect.objectContaining({ waitUntil: 'commit' }))
    expect([...new Set(state.read)]).toEqual([ONEDRIVE.signedIn])
    expect(frame.evaluate).not.toHaveBeenCalled()
    expect(frame.addStyleTag).not.toHaveBeenCalled()
    expect(state.clicks).toEqual([])
    expect(frame.close).toHaveBeenCalled()
  })

  test.for([
    { provider: GOOGLE_DRIVE, card: ['interaction', 'evaluation'] },
    { provider: ONEDRIVE, card: ['evaluation'] },
  ])('signing in to $provider.name shows one card, as the window opens, and the page attached after it shows none', async ({ provider, card }) => {
    const cards: string[][] = []
    const allowed = new Set<string>()
    /** As FKN asks: one card for what nobody allowed on these hosts yet, and none when that is nothing. */
    const ask = (domains: string[], requests: Array<{ category: string }>) => {
      const open = requests.filter(({ category }) => domains.some(host => !allowed.has(`${category} ${host}`)))
      if (open.length > 0) cards.push(open.map(({ category }) => category))
      for (const { category } of open) for (const host of domains) allowed.add(`${category} ${host}`)
      return requests.map(() => ({ allow: true }))
    }
    const { frame, state } = fakeWindow()
    const asked = vi.fn()
    lib.attachFrame.mockImplementation(async ({ window, domains, permissions = [] }: { window?: object, domains: string[], permissions?: Array<{ category: string }> }) => {
      if (window) {
        ask(domains, permissions)
        return frame
      }
      return {
        backend: () => 'cloud',
        on: () => {},
        evaluate: () => Promise.reject(new Error('Nothing is behind this page.')),
        requestPermissions: async (requests: Array<{ category: string }>) => {
          asked()
          return ask(domains, requests)
        },
      }
    })
    const session = await site(provider)
    const signing = session.signIn()
    expect(cards).toEqual([card])
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_500)
    await signing
    expect(asked).toHaveBeenCalledTimes(1)
    expect(cards).toEqual([card])
    session.close()
  })

  test('a request the package refuses to build is failed, never a rejection', async () => {
    const made = await warmed()
    expect(await made.frames.signIn({ ...GOOGLE, url: 'not a url' })).toBe('failed')
    expect(lib.attachFrame).not.toHaveBeenCalled()
  })
})

test('an attach hands attachFrame its iframe, domains, jar, blank page and onClose, which lets FKN replace its frame', async () => {
  const made = await warmed()
  lib.attachFrame.mockResolvedValue(fakeWindow().frame)
  const iframe = {} as HTMLIFrameElement
  const onClose = () => {}
  await made.frames.attach({ iframe, domains: REQUEST.domains, jar: 'persistent', blank: 'https://files.example.test/', onClose })
  expect(lib.attachFrame.mock.calls[0]?.[0]).toEqual({ iframe, domains: REQUEST.domains, cookies: 'persistent', blank: { url: 'https://files.example.test/' }, onClose })
})

test('an attached page reports the origin of each document until the listener stops', async () => {
  const made = await warmed()
  const { frame, emitDocument } = fakeWindow()
  lib.attachFrame.mockResolvedValue(frame)
  const page = await made.frames.attach({ iframe: {} as HTMLIFrameElement, domains: ONEDRIVE.domains, jar: 'persistent' })
  const listen = vi.fn()
  const stop = page.onDocument(listen)
  emitDocument('https://login.live.com')
  emitDocument('https://onedrive.live.com')
  stop()
  emitDocument('https://login.live.com')
  expect(listen.mock.calls).toEqual([['https://login.live.com'], ['https://onedrive.live.com']])
  expect(frame.evaluate).not.toHaveBeenCalled()
})

test('a Social share hands social.share the url and the title, and no title when there is none', async () => {
  const made = await platform()
  socialLib.share.mockResolvedValue({ ok: true, sent: true })
  const url = 'https://drive.fkn.app/s/550e8400-e29b-41d4-a716-446655440000#k'
  expect(await made.social.share(url, 'Trip')).toEqual({ ok: true, sent: true })
  await made.social.share(url)
  expect(socialLib.share.mock.calls).toEqual([[{ url, title: 'Trip' }], [{ url }]])
})
