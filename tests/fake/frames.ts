import type { Context } from 'node:vm'

import type { AttachedPage, Platform, SignInOutcome, SignInRequest } from '../../src/platform/port'
import type { MockRequest, MockResponse } from './google-service'

import { createContext, runInContext } from 'node:vm'

import { platformError } from '../../src/platform/port'

/** The network as the service's page sees it: `signedIn` is whether the frame's cookie jar holds a session. */
export type PageFetch = (request: Request, jar: { signedIn: boolean }) => Promise<Response>

/** Servers answering one request at a time, as `tests/fake/google-service.ts` does. */
export type Network = (request: MockRequest) => Promise<MockResponse>

type PageEvent = { data: unknown, origin: string, ports: MessagePort[] }

type Doc = { context: Context, listeners: Set<(event: PageEvent) => void>, ports: MessagePort[], url: URL }

type Page = { page: AttachedPage, navigate: () => void, spurious: () => void, die: () => void, end: () => void, closed: () => boolean, origin: () => string }

type Cookie = { name: string, value: string, domain: string, hostOnly: boolean, httpOnly: boolean }

type Init = { method?: string, headers?: unknown, body?: unknown, credentials?: RequestCredentials, redirect?: RequestRedirect }

const APP_ORIGIN = 'https://drive.fkn.app'

const SAFE_RESPONSE = ['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma']

const failed = () => new TypeError('Failed to fetch')

const lowerHeaders = (headers: unknown): Record<string, string> => {
  if (!headers) return {}
  const entries = headers instanceof Headers ? [...headers.entries()]
    : Array.isArray(headers) ? headers as [string, string][]
    : Object.entries(headers as Record<string, string>)
  return Object.fromEntries(entries.map(([name, value]) => [name.toLowerCase(), String(value)]))
}

const bytesOf = (body: unknown): Uint8Array | null => {
  if (body === undefined || body === null) return null
  if (typeof body === 'string') return new TextEncoder().encode(body)
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))
  if (body instanceof ArrayBuffer || Object.prototype.toString.call(body) === '[object ArrayBuffer]') return new Uint8Array((body as ArrayBuffer).slice(0))
  throw new TypeError(`The fake fetch takes no body of ${Object.prototype.toString.call(body)}`)
}

const isSimpleHeader = (name: string, value: string) =>
  ['accept', 'accept-language', 'content-language'].includes(name)
  || (name === 'content-type' && /^(text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)\b/.test(value))
  || (name === 'range' && /^bytes=\d+-\d*$/.test(value))

/** The site a host is on. No host here is under a suffix of more than one label. */
const siteOf = (host: string) => host.split('.').slice(-2).join('.')

const listed = (value: string | undefined) => (value ?? '').split(',').map(each => each.trim().toLowerCase()).filter(Boolean)

/**
 * `Platform['frames']` for node. Every document of an attached page is a `node:vm` context of its own, and `evaluate`
 * rebuilds a function there from its source, or runs a string there as an expression, so code that reaches outside
 * itself fails as in a page. An iframe element is attached once, as on the cloud. A frame on `native` is the extension's:
 * it refuses `blank`.
 *
 * With `fetch` every request goes to it as before, from the one service origin. With `network` each document has the
 * origin it was presented at or navigated to, and its `fetch` behaves as a browser's: cookies kept per host and sent by
 * `credentials`, Set-Cookie applied, CORS and its preflight, and redirects followed, refused, or answered as
 * `opaqueredirect`.
 */
export const createFakeFrames = (options: {
  origin?: string
  fetch?: PageFetch
  network?: Network
  extension?: boolean
  /** What a sign-in window's `has` answers; the jar's flag by default. */
  signedIn?: () => boolean
  /** How many times as fast as here time goes by in the documents. */
  pace?: number
}) => {
  const { pace = 1 } = options
  const began = Date.now()
  const jar = { signedIn: true }
  const cookies: Cookie[] = []
  const storages = new Map<string, Map<string, string>>()
  const counts = {
    attaches: 0,
    evaluates: 0,
    windows: 0,
    allows: 0,
    blanks: [] as string[],
    signIns: [] as SignInRequest[],
    /** The domains of every sign-out of the jar. */
    signOuts: [] as string[][],
    warms: 0,
    childIframes: [] as Array<{ src: string, removed: boolean }>,
  }
  let declined = false
  let sandboxed = false
  let nextSignIn: Exclude<SignInOutcome, 'authed'> | null = null
  const windows = new Set<(outcome: SignInOutcome) => void>()
  const pages: Page[] = []
  const iframes = new Set<HTMLIFrameElement>()

  const gone = () => platformError('unavailable', 'frame: the attachment ended')

  const matching = (host: string) => cookies.filter(cookie => (cookie.hostOnly ? host === cookie.domain : host === cookie.domain || host.endsWith(`.${cookie.domain}`)))

  const store = (url: URL, lines: string[]) => {
    for (const line of lines) {
      const [pair = '', ...attributes] = line.split(';').map(part => part.trim())
      const at = pair.indexOf('=')
      const name = pair.slice(0, at)
      const fields = new Map(attributes.map(attribute => {
        const [key = '', value = ''] = attribute.split('=')
        return [key.toLowerCase(), value] as const
      }))
      const domain = fields.get('domain')?.replace(/^\./, '') ?? url.hostname
      const index = cookies.findIndex(cookie => cookie.name === name && cookie.domain === domain)
      if (index >= 0) cookies.splice(index, 1)
      if (Number(fields.get('max-age') ?? 1) <= 0) continue
      cookies.push({ name, value: pair.slice(at + 1), domain, hostOnly: !fields.has('domain'), httpOnly: fields.has('httponly') })
    }
  }

  const sent = (url: URL) => Object.fromEntries(matching(url.hostname).map(cookie => [cookie.name, cookie.value]))

  const storageFor = (origin: string, kind: 'persistent' | 'native' = 'persistent') => {
    const key = `${kind}\0${origin}`
    let map = storages.get(key)
    if (!map) {
      map = new Map()
      storages.set(key, map)
    }
    return map
  }

  const storageView = (origin: string, kind: 'persistent' | 'native') => {
    const map = storageFor(origin, kind)
    return {
      get length() {
        return map.size
      },
      key: (index: number) => [...map.keys()][index] ?? null,
      getItem: (key: string) => map.get(String(key)) ?? null,
      setItem: (key: string, value: string) => {
        map.set(String(key), String(value))
      },
      removeItem: (key: string) => {
        map.delete(String(key))
      },
      clear: () => {
        map.clear()
      },
    }
  }

  const applyMockStorage = (origin: string, headers: Record<string, string>, kind: 'persistent' | 'native') => {
    const raw = headers['x-mock-localstorage']
    if (!raw) return
    try {
      const entries = JSON.parse(raw) as Array<[string, string]>
      const map = storageFor(origin, kind)
      for (const [key, value] of entries) map.set(key, value)
    } catch {}
  }

  const respond = (answer: MockResponse, url: URL, cross: boolean, redirected: boolean) => {
    const exposed = [...SAFE_RESPONSE, ...listed(answer.headers['access-control-expose-headers'])]
    const headers = Object.entries(answer.headers).filter(([name]) => !cross || exposed.includes(name.toLowerCase()))
    const body = [101, 204, 205, 304].includes(answer.status) ? null : answer.body as BodyInit | null
    const response = new Response(body, { status: answer.status, headers })
    return Object.defineProperties(response, {
      url: { value: url.href },
      redirected: { value: redirected },
      type: { value: cross ? 'cors' : 'basic' },
    })
  }

  const opaqueRedirect = (url: URL) =>
    Object.defineProperties(new Response(null), { status: { value: 0 }, ok: { value: false }, type: { value: 'opaqueredirect' }, url: { value: url.href } })

  const allowedBy = (answer: MockResponse, origin: string, credentials: RequestCredentials) => {
    const allowOrigin = answer.headers['access-control-allow-origin']
    if (credentials === 'include') return allowOrigin === origin && answer.headers['access-control-allow-credentials'] === 'true'
    return allowOrigin === origin || allowOrigin === '*'
  }

  const preflight = async (network: Network, url: URL, origin: string, method: string, headers: Record<string, string>, credentials: RequestCredentials) => {
    const asked = Object.keys(headers).filter(name => !isSimpleHeader(name, headers[name] ?? '')).sort()
    if (['GET', 'HEAD', 'POST'].includes(method) && asked.length === 0) return
    const answer = await network({
      method: 'OPTIONS',
      url: url.href,
      headers: { 'access-control-request-method': method, ...(asked.length ? { 'access-control-request-headers': asked.join(',') } : {}) },
      body: null,
      origin,
      cookies: {},
    })
    const methods = listed(answer.headers['access-control-allow-methods'])
    const names = listed(answer.headers['access-control-allow-headers'])
    const ok = answer.status >= 200 && answer.status < 300 && allowedBy(answer, origin, credentials)
      && (['GET', 'HEAD', 'POST'].includes(method) || methods.includes(method.toLowerCase()))
      && asked.every(name => names.includes(name))
    if (!ok) throw failed()
  }

  /** A request of the document at `from`, as its `fetch` makes it. */
  const browse = async (network: Network, from: URL, input: string, init: Init = {}): Promise<Response> => {
    let url = new URL(input, from)
    let method = (init.method ?? 'GET').toUpperCase()
    const headers = lowerHeaders(init.headers)
    let body = bytesOf(init.body)
    const credentials = init.credentials ?? 'same-origin'
    const redirect = init.redirect ?? 'follow'
    for (let hops = 0; hops < 20; hops++) {
      const cross = url.origin !== from.origin
      const withCookies = credentials === 'include' || (credentials === 'same-origin' && !cross)
      if (cross) await preflight(network, url, from.origin, method, headers, credentials)
      const answer = await network({ method, url: url.href, headers, body, origin: from.origin, cookies: withCookies ? sent(url) : {} })
      if (withCookies) store(url, answer.cookies)
      if (cross && !allowedBy(answer, from.origin, credentials)) throw failed()
      const location = answer.headers.location
      if (answer.status >= 300 && answer.status < 400 && answer.status !== 304 && location) {
        if (redirect === 'manual') return opaqueRedirect(url)
        if (redirect === 'error') throw failed()
        url = new URL(location, url)
        if (answer.status === 303 || method === 'POST') {
          method = 'GET'
          body = null
        }
        continue
      }
      return respond(answer, url, cross, hops > 0)
    }
    throw failed()
  }

  const document = (app: { listeners: Set<(event: PageEvent) => void> }, url: URL, kind: 'persistent' | 'native'): Doc => {
    const listeners = new Set<(event: PageEvent) => void>()
    const { network } = options
    const fetch = network
      ? (input: string, init?: Init) => browse(network, url, String(input), init)
      : (input: string, init?: RequestInit) => (options.fetch as PageFetch)(new Request(new URL(input, url), init), { ...jar })
    const globals: Record<string, unknown> = {
      fetch,
      MessageChannel,
      ReadableStream,
      crypto,
      TextEncoder,
      TextDecoder,
      URL,
      URLSearchParams,
      Headers,
      Response,
      setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / pace),
      clearTimeout,
      Date: class extends Date {
        static override now = () => began + (Date.now() - began) * pace
      },
      location: { href: url.href, origin: url.origin, host: url.host, hostname: url.hostname },
      document: {
        get cookie() {
          return matching(url.hostname).filter(cookie => !cookie.httpOnly).map(cookie => `${cookie.name}=${cookie.value}`).join('; ')
        },
        createElement: (tag: string) => {
          if (tag.toLowerCase() !== 'iframe') throw new Error(`fake document creates no <${tag}>`)
          const record = { src: '', removed: false }
          let currentHref = 'about:blank'
          return {
            src: '',
            setAttribute: () => {},
            contentWindow: {
              location: {
                get href() {
                  if (!currentHref || currentHref === 'about:blank') return 'about:blank'
                  if (new URL(currentHref).origin !== url.origin) {
                    throw new DOMException(`Blocked a frame with origin "${url.origin}" from accessing a cross-origin frame.`, 'SecurityError')
                  }
                  return currentHref
                },
              },
            },
            remove: () => {
              record.removed = true
            },
            _record: record,
            _setHref: (next: string) => {
              currentHref = next
            },
          }
        },
        body: {
          appendChild: (element: { src?: string, _record?: { src: string, removed: boolean }, _setHref?: (href: string) => void }) => {
            const src = String(element.src ?? '')
            const record = element._record ?? { src, removed: false }
            record.src = src
            counts.childIframes.push(record)
            if (network && src) {
              void load(new URL(src, url), kind).then(final => {
                element._setHref?.(final.href)
              }, () => element._setHref?.('data:,'))
            }
            return element
          },
        },
      },
      addEventListener: (type: string, listener: (event: PageEvent) => void) => {
        if (type === 'message') listeners.add(listener)
      },
      removeEventListener: (type: string, listener: (event: PageEvent) => void) => {
        if (type === 'message') listeners.delete(listener)
      },
      parent: {
        postMessage: (data: unknown) => {
          for (const listener of app.listeners) listener({ data: structuredClone(data), origin: url.origin, ports: [] })
        },
      },
      origin: sandboxed ? 'null' : url.origin,
    }
    Object.defineProperty(globals, 'localStorage', {
      get: () => {
        if (sandboxed) throw new DOMException('localStorage is not available.', 'SecurityError')
        return storageView(url.origin, kind)
      },
    })
    globals.self = globals
    const context = createContext(globals)
    return { context, listeners, ports: [], url }
  }

  /** Where a top-level load of `target` ends, following its redirects, with the cookies it sets kept. */
  const load = async (target: URL, kind: 'persistent' | 'native') => {
    const { network } = options
    if (!network) return target
    let url = target
    for (let hops = 0; hops < 20; hops++) {
      const answer = await network({ method: 'GET', url: url.href, headers: {}, body: null, origin: null, cookies: sent(url) })
      store(url, answer.cookies)
      if (answer.status >= 200 && answer.status < 300) applyMockStorage(url.origin, answer.headers, kind)
      const location = answer.headers.location
      if (!(answer.status >= 300 && answer.status < 400 && location)) return url
      url = new URL(location, url)
    }
    throw platformError('unavailable', 'frame: too many redirects')
  }

  const attach = (iframe: HTMLIFrameElement, native: boolean, blank: string | undefined, onClose: (() => void) | undefined): Page => {
    if (iframes.has(iframe)) throw platformError('unavailable', 'cloud.attachFrame: this iframe is already attached; use a fresh iframe')
    if (blank !== undefined && native) throw platformError('invalid', 'attachFrame: blank runs on the cloud render proxy, which has no browser cookies')
    iframes.add(iframe)
    counts.attaches++
    if (blank !== undefined) counts.blanks.push(blank)
    const kind: 'persistent' | 'native' = native ? 'native' : 'persistent'
    const messages = new Set<(event: PageEvent) => void>()
    const documents = new Set<() => void>()
    let doc = document({ listeners: messages }, new URL(blank ?? (options.origin ? `${options.origin}/` : 'about:blank')), kind)
    let closed = false
    let dead = false
    let ended = false
    const live = () => {
      if (closed || dead) throw gone()
    }
    const navigate = (to = doc.url) => {
      for (const port of doc.ports) port.close()
      doc = document({ listeners: messages }, to, kind)
      for (const listener of [...documents]) listener()
    }
    const page: AttachedPage = {
      backend: native ? 'extension' : 'cloud',
      goto: async url => {
        live()
        navigate(await load(new URL(url), kind))
      },
      evaluate: async <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A): Promise<R> => {
        live()
        counts.evaluates++
        if (typeof run === 'string') return structuredClone(await (runInContext(run, doc.context) as R | Promise<R>))
        const rebuilt = runInContext(`(${run.toString()})`, doc.context) as (arg: A) => R | Promise<R>
        return structuredClone(await rebuilt(structuredClone(arg) as A))
      },
      post: async (message, targetOrigin, transfer = []) => {
        if (closed || ended) throw gone()
        if (dead || new URL(targetOrigin).origin !== doc.url.origin) return
        const target = doc
        const ports = transfer.filter((each): each is MessagePort => each instanceof MessagePort)
        target.ports.push(...ports)
        const event = { data: structuredClone(message), origin: APP_ORIGIN, ports }
        queueMicrotask(() => {
          for (const listener of [...target.listeners]) listener(event)
        })
      },
      onMessage: listener => {
        messages.add(listener)
        return () => {
          messages.delete(listener)
        }
      },
      onDocument: listener => {
        documents.add(listener)
        return () => {
          documents.delete(listener)
        }
      },
      allow: async () => {
        live()
        counts.allows++
        return !declined
      },
      close: () => {
        closed = true
        for (const port of doc.ports) port.close()
      },
    }
    const spurious = () => {
      for (const listener of [...documents]) listener()
    }
    const die = () => {
      dead = true
      for (const port of doc.ports) port.close()
    }
    const end = () => {
      if (native || closed || ended) return
      ended = true
      die()
      onClose?.()
    }
    const made = { page, navigate: () => navigate(), spurious, die, end, closed: () => closed, origin: () => doc.url.origin }
    pages.push(made)
    return made
  }

  const frames: Platform['frames'] = {
    extension: () => options.extension ?? false,
    warm: () => {
      counts.warms++
    },
    attach: async ({ iframe, jar: kind, blank, onClose }) => attach(iframe, kind === 'native', blank, onClose).page,
    // The window is watched every few milliseconds until the jar is signed in (`authed`) or a test closes it (`closed`).
    signIn: request => {
      counts.signIns.push(request)
      const forced = nextSignIn
      nextSignIn = null
      if (forced && forced !== 'closed') return Promise.resolve(forced)
      counts.windows++
      if (forced === 'closed') return Promise.resolve('closed')
      return new Promise<SignInOutcome>(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const end = (outcome: SignInOutcome) => {
          clearTimeout(timer)
          windows.delete(end)
          resolve(outcome)
        }
        const watch = () => {
          if (options.signedIn?.() ?? jar.signedIn) return end('authed')
          timer = setTimeout(watch, 5)
        }
        windows.add(end)
        watch()
      })
    },
    // As FKN clears its jar: every cookie of each domain's whole site, those a single host set for itself included.
    signOut: async domains => {
      counts.signOuts.push(domains)
      const sites = new Set(domains.map(siteOf))
      cookies.splice(0, cookies.length, ...cookies.filter(cookie => !sites.has(siteOf(cookie.domain))))
      jar.signedIn = false
    },
  }

  const latest = (origin?: string) => {
    const page = pages.findLast(each => !each.closed() && (origin === undefined || each.origin() === origin))
    if (!page) throw new Error('No page is attached.')
    return page
  }

  return {
    frames,
    counts,
    /** A new document in the latest live page (of `origin`): what was installed is gone, and `document` listeners fire. */
    navigate: (origin?: string) => latest(origin).navigate(),
    /** A `document` event for the document the page already holds, which still runs what was installed. */
    spurious: (origin?: string) => latest(origin).spurious(),
    /** The latest page (of `origin`) stops delivering anything, and its calls reject, with no `document` event. */
    die: (origin?: string) => latest(origin).die(),
    /** FKN replaces its own frame: every live cloud page stops, its calls reject, and its `onClose` is called. */
    replace: () => {
      for (const each of pages) each.end()
    },
    signOut: () => {
      jar.signedIn = false
    },
    signIn: () => {
      jar.signedIn = true
    },
    /** The next sign-in answers `outcome` without a window, or for `closed` with a window closed before any sign-in. */
    nextSignIn: (outcome: Exclude<SignInOutcome, 'authed'>) => {
      nextSignIn = outcome
    },
    /** Closes every open sign-in window, as the person would. */
    closeWindows: () => {
      for (const end of [...windows]) end('closed')
    },
    /** Every later `allow` answers `false`. */
    /** Every later document is sandboxed: its `self.origin` is opaque, while its `location` still names its url. */
    sandbox: () => {
      sandboxed = true
    },
    decline: () => {
      declined = true
    },
    open: () => pages.filter(each => !each.closed()).length,
    /** The origin of every live page, in the order they were attached. */
    origins: () => pages.filter(each => !each.closed()).map(each => each.origin()),
    /** A top-level request to `url`, as the person's own browser makes one, keeping the cookies it sets. */
    visit: async (url: string, init: Init = {}) => {
      const target = new URL(url)
      const answer = await (options.network as Network)({
        method: init.method ?? 'GET',
        url: target.href,
        headers: lowerHeaders(init.headers),
        body: bytesOf(init.body),
        origin: target.origin,
        cookies: sent(target),
      })
      store(target, answer.cookies)
      applyMockStorage(target.origin, answer.headers, 'persistent')
      return answer
    },
    /** Every cookie the jar holds, by name, for `host`. */
    cookies: (host: string) => Object.fromEntries(matching(host).map(cookie => [cookie.name, cookie.value])),
    storage: (origin: string, kind: 'persistent' | 'native' = 'persistent') => storageFor(origin, kind),
    clearCookies: () => {
      cookies.length = 0
    },
    closeAll: () => {
      for (const each of pages) each.page.close()
      for (const end of [...windows]) end('closed')
    },
  }
}

export type FakeFrames = ReturnType<typeof createFakeFrames>
