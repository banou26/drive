import type { AuthAdapter } from '@banou/fkn-3p-auth'
import type { CategoryRequest, Frame } from '@fkn/lib'
import type { AttachedPage, Platform, SignInRequest } from './port'

import { openAuthWindow } from '@banou/fkn-3p-auth'
import { createGoogleAuthAdapter, DEFAULT_GOOGLE_INTERACTION_REASON } from '@banou/fkn-3p-auth/google'
import { social } from '@banou/social'
import { getBackgroundRun, isExtensionExposed, readExtensionHandshake, requestBackgroundRun, stopBackgroundRun } from '@fkn/lib/extension'
import { mount, prepareWidget } from '@fkn/lib/packages'

import { createFknFiles, translate } from './fkn-files'

type Root = typeof import('@fkn/lib')

let loaded: Root | null = null
let loading: Promise<Root> | null = null

// The root entry reaches the library's sockets and their Node shims, so it is loaded for frames and synced folders only.
const root = (): Promise<Root> => {
  loading ??= import('@fkn/lib').then(module => {
    loaded = module
    return module
  }, (error: unknown) => {
    loading = null
    throw error
  })
  return loading
}

const listening = (subscribe: (signal: AbortSignal) => void) => {
  const stop = new AbortController()
  subscribe(stop.signal)
  return () => stop.abort()
}

const runningCode = (reason: string): CategoryRequest => ({ category: 'evaluation', reason })

const pageOf = (frame: Frame, iframe: HTMLIFrameElement): AttachedPage => ({
  backend: frame.backend() === 'extension' ? 'extension' : 'cloud',
  goto: async (url, timeout) => {
    await translate(frame.goto(url, timeout === undefined ? undefined : { timeout }))
  },
  evaluate: <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A) => translate(frame.evaluate(run, arg)) as Promise<R>,
  post: (message, targetOrigin, transfer = []) => translate(frame.postMessage(message, targetOrigin, transfer)),
  onMessage: listener =>
    listening(signal => frame.on('message', ({ origin, data, ports }) => listener({ origin, data, ports }), { signal })),
  onDocument: listener => listening(signal => frame.on('document', ({ origin }) => listener(origin), { signal })),
  allow: async reason => {
    const grants = await translate(frame.requestPermissions([runningCode(reason)]))
    return grants.length > 0 && grants.every(grant => grant.allow)
  },
  close: () => iframe.remove(),
})

// `permissions` are the one card the window shows as it opens. Google's adapter needs Interaction of its own: with no login
// link to click, it only steers past Google's dead ends. The plain adapter's read is `count()`, Site data at severity 0,
// so it needs none. Neither runs code in the window: that is for the pages attached after the sign-in.
const adapterOf = (request: SignInRequest): AuthAdapter => {
  const { id, url: entryUrl, domains, jar: cookies, signedIn } = request
  const later = runningCode(request.reason)
  if (request.with === 'google') {
    const permissions: CategoryRequest[] = [{ category: 'interaction', reason: DEFAULT_GOOGLE_INTERACTION_REASON }, later]
    return createGoogleAuthAdapter({ id, entryUrl, loginLinkSelector: '', domains, cookies, permissions, signedInSelector: signedIn })
  }
  return { id, entryUrl, domains, cookies, permissions: [later], isSignedIn: async frame => await frame.locator(signedIn).count() > 0 }
}

// Nothing is awaited before `openAuthWindow`, so with the library loaded its window opens on the click itself.
const signIn: Platform['frames']['signIn'] = request => {
  try {
    return openAuthWindow(adapterOf(request), { client: () => loaded ?? undefined, onNotReady: () => void root().catch(() => {}) })
      .then(outcome => outcome.status === 'closed' && outcome.error !== undefined ? 'closed-early' : outcome.status, () => 'failed' as const)
  } catch {
    return Promise.resolve('failed')
  }
}

export const createFknPlatform = (): Platform => ({
  ...createFknFiles(),
  background: {
    supported: () => {
      const handshake = readExtensionHandshake()
      return handshake.status === 'ok' && !!handshake.operations?.includes('backgroundRun')
    },
    running: getBackgroundRun,
    start: reason => requestBackgroundRun({ reason }),
    stop: stopBackgroundRun,
  },
  frames: {
    extension: () => isExtensionExposed(),
    warm: () => void root().catch(() => {}),
    attach: async ({ iframe, domains, jar, blank, onClose }) => {
      const { attachFrame } = await translate(root())
      const options = { iframe, domains, cookies: jar, ...(blank ? { blank: { url: blank } } : {}), ...(onClose ? { onClose } : {}) }
      return pageOf(await translate(attachFrame(options)), iframe)
    },
    signIn,
  },
  packages: {
    prepareWidget: (uri, options) => translate(prepareWidget(uri, options)),
    mount: (uri, options) => translate(mount(uri, options)),
  },
  setIdle: idle => void root().then(({ shell }) => shell.setIdle(idle)).catch(() => {}),
  social: {
    share: (url, title) => social.share({ url, ...(title ? { title } : {}) }),
  },
})
