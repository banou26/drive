import type { Id, SiteConfig } from '../../domain/types'
import type { AttachedPage, Platform, SignInOutcome } from '../../platform/port'
import type { SiteProvider } from './agent'
import type { Bridge } from './bridge'
import type { Source } from './located'
import type { Schedule } from './schedule'

import { toBase64Url } from '../../crypto/bytes'
import { createBridge } from './bridge'
import { locatedRead } from './located'
import { isPageLost, pageLost, siteError } from './protocol'
import { readerAgent } from './reader'
import { timer } from './schedule'

export type SiteStatus = 'ready' | 'signed-out' | 'unknown'

/**
 * What this device keeps of the person's sign-in to a service: `null` before the first one, then a hash that tells their
 * account from another and names nobody. Nothing else about the session is kept.
 */
export type Seen = { get: () => string | null, set: (mark: string | null) => void }

/** Kept before the account was: it stands for the first account the service answers. */
const ANY_ACCOUNT = '1'

export const createSeen = (seen = false): Seen => {
  let mark = seen ? ANY_ACCOUNT : null
  return {
    get: () => mark,
    set: next => {
      mark = next
    },
  }
}

/**
 * One service's page, attached on first use and closed after `idleMs` with nothing in flight, or at once when the
 * platform ends it (FKN replacing its own frame), so the next use attaches a new one. While the session is
 * signed out every operation rejects `denied` at once and the frame is not touched, until `signIn` finds the person
 * signed in again. A session starts signed out on a device that never signed in, so only `signIn`, which follows a
 * click, ever attaches the page there and asks to run code on it.
 * On FKN's jar a `blank` provider runs in an empty page presented at its origin; on the extension the page loads the
 * service's app, and a redirect off its origin is signed out. A provider with a `reader` reads bytes through a second
 * empty page presented at the reader's origin, attached on the first read and closed with the first. On the browser's
 * own session a provider that is not `native` is never attached: every operation rejects `unavailable`.
 * It works for one account, the first this device signed in with. FKN's jar holds one sign-in per service for every
 * session on it, so when that is another account's the session is signed out, with nothing else asked of the service.
 */
export type SiteSession = Pick<Bridge, 'call' | 'read' | 'upload'> & {
  status: () => SiteStatus
  /** Whether the person signed in there on this device before. */
  seen: () => boolean
  subscribe: (listener: () => void) => () => void
  /**
   * Opens the service's sign-in window through the platform, so it must be called first thing in a click handler.
   * When the window showed the person signed in, or closed (they may have signed in before closing it), the page is
   * attached again and the service asked who is signed in: `authed` once it answers, otherwise `failed` after `authed`
   * and `closed` after `closed`. Any other outcome is answered as it is, with nothing attached and the status unmoved.
   * When it is another account, FKN's jar is signed out of the service so the next window lets the person choose, and
   * the answer is `failed`. The browser's own session is never signed out.
   * A storage on the browser's own session in a service that does not work there answers `unsupported` and opens nothing.
   */
  signIn: () => Promise<SignInOutcome>
  /**
   * Signs FKN's jar out of the service, and with it every other session there, and forgets the account on this device, so
   * the next sign-in may be to any. Rejects on the browser's own session.
   */
  signOut: () => Promise<void>
  /** Ends the session for good: whatever is asked of it after rejects, and no page is attached again. */
  close: () => void
}

/**
 * `mount` answers a NEW iframe element, already in the document, on every call: an attachment cannot be made twice on
 * one iframe.
 */
export type SiteSessionOptions = {
  frames: Platform['frames']
  mount: () => HTMLIFrameElement
  provider: SiteProvider
  /** `id` is the storage's. What `seen` keeps is a hash of it and the account, so it cannot be matched across storages. */
  config: Pick<SiteConfig, 'jar' | 'folder'> & { id?: Id }
  /** In memory by default. */
  seen?: Seen
  /** Holds to no account of its own: once one that is not its own was signed out of the jar, the next may be any. */
  anyAccount?: true
  schedule?: Schedule
  idleMs?: number
}

type Linked = { page: AttachedPage, bridge: Bridge }

type Held = Linked & { reader: Promise<Linked> | null, dropped: boolean }

const signedOut = () => siteError('denied', 'Sign in to this storage again.')

/** What every operation rejects with when the service answers for another account than this device's. */
const OTHER_ACCOUNT = siteError('signed-out', 'Another account is signed in there.')

const markOf = async (text: string) =>
  toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))

/** Every open session on FKN's jar, which holds one sign-in per service: what one of them does to it holds for the others there. */
const onJar = new Set<{ domains: string[], end: () => void, again: () => void }>()

export const createSiteSession = (options: SiteSessionOptions): SiteSession => {
  const { frames, provider, config, schedule = timer, idleMs = 5 * 60_000 } = options
  const seen = options.seen ?? createSeen()
  const listeners = new Set<() => void>()
  let status: SiteStatus = seen.get() ? 'unknown' : 'signed-out'
  let held: Promise<Held> | null = null
  let busy = 0
  let generation = 0
  let closed = false
  let cancelIdle = () => {}

  const setStatus = (next: SiteStatus) => {
    if (status === next) return
    status = next
    for (const listener of listeners) listener()
  }

  const drop = () => {
    const was = held
    held = null
    generation++
    const close = ({ page, bridge }: Linked) => {
      bridge.close()
      page.close()
    }
    void was?.then(dropped => {
      dropped.dropped = true
      close(dropped)
      void dropped.reader?.then(close, () => {})
    }, () => {})
  }

  const reason = provider.purpose ?? `Keep your Drive files in your ${provider.name} storage`
  const unserved = config.jar === 'native' && !provider.native
  const notServed = () => siteError('unavailable', `${provider.name} does not work in the browser's own session.`)

  const attachFrame = async (blank?: string) => {
    const iframe = options.mount()
    return frames.attach({ iframe, domains: provider.domains, jar: config.jar, onClose: drop, ...(blank ? { blank } : {}) }).catch((error: unknown) => {
      iframe.remove()
      const { code, message } = error as { code?: unknown, message: string }
      throw code === 'unavailable' ? siteError('busy', message) : error
    })
  }

  const notAllowed = () => siteError('denied', `Running code on ${provider.name} was not allowed.`)

  // The page is handed over only once this resolves, so nothing else is asked of the service for another account.
  const whoami = async ({ bridge }: Held, at: number) => {
    try {
      const account = await bridge.call('whoami', [])
      const kept = seen.get() ?? ANY_ACCOUNT
      const mark = account === '' ? kept : await markOf(`${config.id} ${account}`)
      // The jar may have been signed out since this page asked.
      if (at !== generation) throw pageLost('This page was closed.')
      if (kept !== ANY_ACCOUNT && kept !== mark) throw OTHER_ACCOUNT
      seen.set(mark)
      setStatus('ready')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'signed-out') setStatus('signed-out')
      throw error
    }
  }

  const attach = async (): Promise<Held> => {
    const at = generation
    const blank = config.jar === 'persistent' && provider.blank
    const page = await attachFrame(blank ? `${provider.origin}/` : undefined)
    try {
      if (!await page.allow(reason)) {
        setStatus('signed-out')
        throw notAllowed()
      }
      if (!blank) {
        await page.goto(provider.appUrl)
        // `self.origin` reads 'null' in an opaque sandboxed document, where `location.origin` would pass and then time out.
        if (config.jar === 'native' && await page.evaluate<string>('self.origin') !== provider.origin) {
          setStatus('signed-out')
          throw siteError('signed-out', `Sign in to ${provider.name} again.`)
        }
      }
      const made = { page, bridge: createBridge({ page, provider, folder: config.folder, schedule }), reader: null, dropped: false }
      await whoami(made, at)
      return made
    } catch (error) {
      page.close()
      throw error
    }
  }

  const attachReader = async (origin: string): Promise<Linked> => {
    const page = await attachFrame(`${origin}/`)
    try {
      if (!await page.allow(reason)) throw notAllowed()
      return { page, bridge: createBridge({ page, provider: { origin, agent: readerAgent }, folder: '', schedule }) }
    } catch (error) {
      page.close()
      throw error
    }
  }

  /** The reader's page, attached on the first read and kept with the session. */
  const sourceOf = async (held: Held): Promise<Source> => {
    const reader = provider.reader
    if (!reader) throw siteError('unavailable', `${provider.name} reads its files itself.`)
    if (held.dropped) throw pageLost('This page was closed.')
    held.reader ??= attachReader(reader.origin).catch((error: unknown) => {
      held.reader = null
      throw error
    })
    const { bridge } = await held.reader
    if (held.dropped) throw pageLost('This page was closed.')
    return (reference, start, end, signal) => bridge.read(reader.url(reference), start, end, signal)
  }

  const streamOf = (held: Held, path: string, start: number, end: number, signal?: AbortSignal) => {
    if (!provider.reader) return held.bridge.read(path, start, end, signal)
    return locatedRead({
      locate: () => held.bridge.call('locate', [path]),
      unlock: reference => held.bridge.call('unlock', [reference]),
      source: () => sourceOf(held),
    }, start, end, signal)
  }

  const open = (): Promise<Held> => {
    if (closed) return Promise.reject(siteError('unavailable', 'This storage was closed.'))
    if (held) return held
    const attaching = attach().catch((error: unknown) => {
      if (held === attaching) held = null
      throw error
    })
    held = attaching
    return attaching
  }

  const begin = (probe: boolean) => {
    if (status === 'signed-out' && !probe) throw signedOut()
    busy++
    cancelIdle()
  }

  // `at` is the generation the operation took its page in: a page dropped since then was replaced already.
  const end = (error?: unknown, at = generation) => {
    if ((error as { code?: unknown } | undefined)?.code === 'signed-out') setStatus('signed-out')
    if (isPageLost(error) && at === generation) drop()
    if (--busy > 0) return
    cancelIdle()
    cancelIdle = schedule(drop, idleMs)
  }

  // A probe attaches and asks the service while the status stays as it is, so it turns ready only once that succeeded.
  const run = async <T>(work: (bridge: Bridge) => Promise<T>, probe = false): Promise<T> => {
    if (unserved) throw notServed()
    begin(probe)
    const at = generation
    try {
      const result = await work((await open()).bridge)
      end()
      return result
    } catch (error) {
      end(error, at)
      throw error
    }
  }

  const read: Bridge['read'] = (path, start, stop, signal) => {
    let inner: ReadableStreamDefaultReader<Uint8Array> | null = null
    let at = generation
    let done = false
    const finish = (error?: unknown) => {
      if (done) return
      done = true
      end(error, at)
    }
    return new ReadableStream<Uint8Array>({
      start: async () => {
        if (unserved) throw notServed()
        begin(false)
      },
      pull: async controller => {
        try {
          if (!inner) {
            at = generation
            inner = streamOf(await open(), path, start, stop, signal).getReader()
          }
          const next = await inner.read()
          if (next.done) {
            finish()
            controller.close()
          } else {
            controller.enqueue(next.value)
          }
        } catch (error) {
          finish(error)
          throw error
        }
      },
      cancel: async reason => {
        finish()
        await inner?.cancel(reason)
      },
    })
  }

  const own = {
    domains: provider.domains,
    end: () => {
      drop()
      setStatus('signed-out')
    },
    // Its next use attaches a new page, which asks whether the account is this session's.
    again: () => {
      if (status !== 'signed-out' || seen.get() === null) return
      drop()
      setStatus('unknown')
    },
  }
  if (config.jar === 'persistent') onJar.add(own)

  const there = () => [...onJar].filter(each => each.domains.some(domain => provider.domains.includes(domain)))

  const leave = async () => {
    if (config.jar === 'native') throw siteError('unavailable', 'The browser\'s own session is never signed out.')
    await frames.signOut(provider.domains)
    for (const each of there()) each.end()
  }

  return {
    call: (op, args) => run(bridge => bridge.call(op, args)),
    read,
    upload: (path, data, uploadOptions) => run(bridge => bridge.upload(path, data, uploadOptions)),
    status: () => status,
    seen: () => seen.get() !== null,
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    signIn: () => {
      if (unserved) return Promise.resolve('unsupported')
      const { id, signInUrl: url, domains, signedIn, signInWith } = provider
      const opening = frames.signIn({ id, url, domains, jar: config.jar, signedIn, reason, ...(signInWith ? { with: signInWith } : {}) })
      return opening.then(outcome => {
        if (outcome !== 'authed' && outcome !== 'closed') return outcome
        drop()
        return run(async () => {}, true).then((): SignInOutcome => {
          if (config.jar === 'persistent') for (const each of there()) each.again()
          return 'authed'
        }, async (error: unknown): Promise<SignInOutcome> => {
          if (error !== OTHER_ACCOUNT) return outcome === 'authed' ? 'failed' : 'closed'
          await leave().then(() => {
            if (options.anyAccount) seen.set(null)
          }, () => {})
          return 'failed'
        })
      })
    },
    signOut: async () => {
      await leave()
      seen.set(null)
    },
    close: () => {
      closed = true
      onJar.delete(own)
      cancelIdle()
      listeners.clear()
      drop()
    },
  }
}
