import type { AuthAdapter } from '@banou/fkn-3p-auth'
import type { Frame } from '@fkn/lib'
import type { AttachedPage, Platform, SignInOutcome, SignInRequest, StoredBlob } from './port'

import { openAuthWindow } from '@banou/fkn-3p-auth'
import { createGoogleAuthAdapter } from '@banou/fkn-3p-auth/google'
import { createShare } from '@banou/social'
import * as account from '@fkn/lib/account'
import { fetch as cloudFetch } from '@fkn/lib/cloud/fetch'
import * as cloudFs from '@fkn/lib/cloud/fs'
import { isExtensionExposed } from '@fkn/lib/extension'
import * as storage from '@fkn/lib/storage'

import { classify } from './errors'
import { errorCode, platformError } from './port'

type Root = typeof import('@fkn/lib')

const social = createShare()

let loaded: Root | null = null
let loading: Promise<Root> | null = null

// The root entry reaches the library's sockets and their Node shims, so it is loaded for frames only, never at boot.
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

const translate = <T>(promise: Promise<T>): Promise<T> =>
  promise.catch((error: unknown) => {
    throw platformError(classify(error), error instanceof Error ? error.message : String(error))
  })

const translateStream = (stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
  const reader = stream.getReader()
  return new ReadableStream({
    pull: async controller => {
      const { done, value } = await translate(reader.read())
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: reason => reader.cancel(reason),
  })
}

const translateBlob = (blob: storage.StoredBlob): StoredBlob => ({
  size: blob.size,
  stream: () => translateStream(blob.stream()),
  arrayBuffer: () => translate(blob.arrayBuffer()),
  slice: (start, end) => translateBlob(blob.slice(start, end)),
})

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
  account: {
    info: () => translate(account.info()),
    login: () => translate(account.login()),
    logout: () => translate(account.logout()),
    onChange: callback => translate(account.onChange(callback)),
  },
  files: {
    list: async () =>
      (await translate(cloudFs.list())).map(({ path, size, updatedAt }) => ({ path, size, updatedAt })),
    read: async path => (await translate(cloudFs.readFileSealed(path))).data,
    write: (path, data) => translate(cloudFs.promises.writeFile(path, data, { contentType: 'application/octet-stream' })),
    remove: path =>
      translate(cloudFs.promises.unlink(path)).catch((error: unknown) => {
        if (errorCode(error) !== 'not-found') throw error
      }),
    quota: async () => {
      const { usedBytes, limitBytes, remaining } = await translate(cloudFs.quota())
      return { usedBytes, limitBytes, remaining }
    },
    unlock: () => translate(cloudFs.unlock()),
  },
  objects: {
    available: () => translate(storage.available()),
    put: (data, options) => translate(storage.put(data, options)),
    get: async (url, key, options) => translateBlob(await translate(storage.get(url, key, options))),
    list: options => translate(storage.list(options)),
    delete: url => translate(storage.delete(url)),
  },
  relay: {
    fetch: (url, init = {}) => translate(cloudFetch(url, { method: 'GET', headers: init.headers, signal: init.signal })),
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
  social: {
    share: url => social.openShare({ url }),
  },
})
