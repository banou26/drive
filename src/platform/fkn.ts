import type { AuthAdapter } from '@banou/fkn-3p-auth'
import type { Frame } from '@fkn/lib'
import type { AttachedPage, Platform, SignInOutcome, SignInRequest } from './port'

import { openAuthWindow } from '@banou/fkn-3p-auth'
import { createGoogleAuthAdapter } from '@banou/fkn-3p-auth/google'
import { social } from '@banou/social'
import { isExtensionExposed } from '@fkn/lib/extension'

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

const pageOf = (frame: Frame, iframe: HTMLIFrameElement): AttachedPage => ({
  backend: frame.backend() === 'extension' ? 'extension' : 'cloud',
  goto: (url, timeout) => translate(frame.goto(url, timeout === undefined ? undefined : { timeout })),
  evaluate: <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A) => translate(frame.evaluate(run, arg)) as Promise<R>,
  post: (message, targetOrigin, transfer = []) => translate(frame.postMessage(message, targetOrigin, transfer)),
  onMessage: listener =>
    listening(signal => frame.on('message', ({ origin, data, ports }) => listener({ origin, data, ports }), { signal })),
  onDocument: listener => listening(signal => frame.on('document', () => listener(), { signal })),
  allow: async reason => {
    const grants = await translate(frame.requestPermissions([{ category: 'evaluation', reason }]))
    return grants.length > 0 && grants.every(grant => grant.allow)
  },
  close: () => iframe.remove(),
})

// Google's adapter asks Interaction only and never Evaluation on its pages; with no login link to click, it only steers
// past Google's own dead ends. The plain adapter's read is `count()`, Site data at severity 0, so it asks nothing.
const adapterOf = (request: SignInRequest): AuthAdapter => {
  const { id, url: entryUrl, domains, jar: cookies, signedIn } = request
  if (request.with === 'google') return createGoogleAuthAdapter({ id, entryUrl, loginLinkSelector: '', domains, cookies, signedInSelector: signedIn })
  return { id, entryUrl, domains, cookies, isSignedIn: async frame => await frame.locator(signedIn).count() > 0 }
}

// Nothing is awaited before `openAuthWindow`, so with the library loaded its window opens on the click itself.
const signIn = (request: SignInRequest): Promise<SignInOutcome> => {
  try {
    return openAuthWindow(adapterOf(request), { client: () => loaded ?? undefined, onNotReady: () => void root().catch(() => {}) })
      .then(outcome => outcome.status, () => 'failed' as const)
  } catch {
    return Promise.resolve('failed')
  }
}

export const createFknPlatform = (): Platform => ({
  ...createFknFiles(),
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
  setIdle: idle => void root().then(({ shell }) => shell.setIdle(idle)).catch(() => {}),
  social: {
    share: (url, title) => social.share({ url, ...(title ? { title } : {}) }),
  },
})
