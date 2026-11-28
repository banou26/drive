// The sign-in window goes through @banou/fkn-3p-auth, which must open it on the click itself, ask nothing it does not
// need (never Evaluation on Google's pages), and turn every way the window can end into one outcome. This runs the real
// package against a mocked @fkn/lib, so what reaches attachFrame and the window is what the app would send.
import type { SignInRequest } from '../../src/platform/port'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

const named = (name: string, fields: object = {}) => Object.assign(new Error(name), { name }, fields)

const lib = vi.hoisted(() => ({
  attachFrame: vi.fn(),
  isLocatorInvalid: (error: unknown) => (error as { name?: string } | null)?.name === 'LocatorInvalidError',
  isLocatorUnsupported: (error: unknown) => (error as { name?: string } | null)?.name === 'LocatorUnsupportedError',
  isPermissionDenied: (error: unknown) => (error as { name?: string } | null)?.name === 'PermissionDeniedError',
}))

vi.mock('@fkn/lib', () => lib)
vi.mock('@fkn/lib/account', () => ({}))
vi.mock('@fkn/lib/cloud/fetch', () => ({ fetch: () => Promise.reject(new Error('unused')) }))
vi.mock('@fkn/lib/cloud/fs', () => ({}))
vi.mock('@fkn/lib/extension', () => ({ isExtensionExposed: () => false }))
vi.mock('@fkn/lib/storage', () => ({}))

/** A window as `attachFrame({ window })` resolves it, signed in once `signIn()` is called, with every call recorded. */
const fakeWindow = () => {
  let end = () => {}
  const closed = new Promise<void>(resolve => {
    end = resolve
  })
  const state = { signedIn: false, clicks: [] as string[], read: [] as string[] }
  const frame = {
    backend: () => 'cloud' as const,
    closed,
    close: vi.fn(async () => end()),
    on: vi.fn(),
    goto: vi.fn(async () => {}),
    evaluate: vi.fn(async () => true),
    addStyleTag: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => {
      const chain = {
        first: () => chain,
        count: async () => {
          state.read.push(selector)
          return state.signedIn || selector.includes('ServiceLogin') ? 1 : 0
        },
        isVisible: async () => true,
        click: async () => {
          state.clicks.push(selector)
        },
      }
      return chain
    }),
  }
  return { frame, state, end }
}

const REQUEST: SignInRequest = { id: 'memory', url: 'https://files.example.test/sign-in', domains: ['files.example.test'], jar: 'persistent', signedIn: '#account' }

const GOOGLE: SignInRequest = {
  id: 'google-drive',
  url: 'https://accounts.google.com/ServiceLogin?continue=https://drive.google.com/drive/my-drive',
  domains: ['drive.google.com', 'accounts.google.com'],
  jar: 'native',
  signedIn: 'button[guidedhelpid="new_menu_button"]',
  with: 'google',
}

/** A platform from a fresh copy of the module, so the library starts unloaded. */
const platform = async () => (await import('../../src/platform/fkn')).createFknPlatform()

/** A platform whose library has loaded. */
const warmed = async () => {
  const made = await platform()
  made.frames.warm()
  await vi.dynamicImportSettled()
  return made
}

beforeEach(() => {
  vi.resetModules()
  lib.attachFrame.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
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
  test('attachFrame runs inside signIn itself, with a window, the request\'s domains and its jar', async () => {
    const made = await warmed()
    const { frame } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(REQUEST)
    expect(lib.attachFrame).toHaveBeenCalledTimes(1)
    expect(lib.attachFrame.mock.calls[0]?.[0]).toEqual({ window: {}, domains: REQUEST.domains, cookies: 'persistent' })
    void signing
  })

  test('the plain adapter goes to the sign-in url and only counts the selector, which asks nothing', async () => {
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
    expect(Object.keys(lib.attachFrame.mock.calls[0]?.[0] ?? {}).sort()).toEqual(['cookies', 'domains', 'window'])
    expect(frame.close).toHaveBeenCalled()
  })

  test('Google\'s adapter asks Interaction only, clicks no login link, and keeps native with no fallback', async () => {
    const made = await warmed()
    const { frame, state } = fakeWindow()
    lib.attachFrame.mockResolvedValue(frame)
    const signing = made.frames.signIn(GOOGLE)
    const options = lib.attachFrame.mock.calls[0]?.[0] as { cookies: string, domains: string[], permissions: Array<{ category: string }> }
    expect([options.cookies, options.domains]).toEqual(['native', GOOGLE.domains])
    expect(options.permissions.map(each => each.category)).toEqual(['interaction'])
    await vi.advanceTimersByTimeAsync(3_500)
    expect(state.clicks).toEqual([])
    state.signedIn = true
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await signing).toBe('authed')
    expect(frame.goto).toHaveBeenCalledWith(GOOGLE.url, expect.anything())
    expect(state.read).toContain(GOOGLE.signedIn)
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

  test.for([
    ['blocked', named('FrameWindowBlockedError')],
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

  test('a request the package refuses to build is failed, never a rejection', async () => {
    const made = await warmed()
    expect(await made.frames.signIn({ ...GOOGLE, url: 'not a url' })).toBe('failed')
    expect(lib.attachFrame).not.toHaveBeenCalled()
  })
})
