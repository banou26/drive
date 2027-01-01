import type { SiteConfig } from '../../domain/types'
import type { AttachedPage, Platform, SignInOutcome } from '../../platform/port'
import type { SiteProvider } from './agent'
import type { Bridge } from './bridge'
import type { Source } from './located'
import type { RefreshState } from './protocol'
import type { Schedule } from './schedule'

import { errorCode } from '../../platform/port'
import { createBridge } from './bridge'
import { locatedRead } from './located'
import { isPageLost, pageLost, siteError } from './protocol'
import { readerAgent } from './reader'
import { timer } from './schedule'

export type SiteStatus = 'ready' | 'signed-out' | 'unknown'

/** Whether the person signed in to this service on this device before. Nothing else about the session is kept. */
export type Seen = { get: () => boolean, set: () => void }

export const createSeen = (seen = false): Seen => ({
  get: () => seen,
  set: () => {
    seen = true
  },
})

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
 */
export type SiteSession = Pick<Bridge, 'call' | 'list' | 'read' | 'upload'> & {
  status: () => SiteStatus
  /** Whether the person signed in there on this device before. */
  seen: () => boolean
  subscribe: (listener: () => void) => () => void
  /**
   * Opens the service's sign-in window through the platform, so it must be called first thing in a click handler.
   * A window closed before it connected returns `closed` and leaves the current page alone. After it connected, the
   * person may have signed in even if they closed the window themselves. Attach a fresh page to check. A successful
   * check returns `authed`, otherwise `failed` after `authed` and `closed` after `closed`.
   * A storage on the browser's own session in a service that does not work there answers `unsupported` and opens nothing.
   */
  signIn: () => Promise<SignInOutcome>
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
  config: Pick<SiteConfig, 'jar' | 'folder'>
  /** Where "signed in on this device before" is remembered, in memory by default. */
  seen?: Seen
  schedule?: Schedule
  idleMs?: number
}

type Linked = { page: AttachedPage, bridge: Bridge }

type Held = Linked & { reader: Promise<Linked> | null, dropped: boolean }

const signedOut = () => siteError('denied', 'Sign in to this storage again.')

export const createSiteSession = (options: SiteSessionOptions): SiteSession => {
  const { frames, provider, config, schedule = timer, idleMs = 5 * 60_000 } = options
  const seen = options.seen ?? createSeen()
  const listeners = new Set<() => void>()
  let status: SiteStatus = seen.get() ? 'unknown' : 'signed-out'
  let held: Promise<Held> | null = null
  let busy = 0
  let generation = 0
  let cancelIdle = () => {}

  const setStatus = (next: SiteStatus) => {
    if (next === 'ready') seen.set()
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

  const reason = `Keep your Drive files in your ${provider.name} storage`
  const unserved = config.jar === 'native' && !provider.native
  const notServed = () => siteError('unavailable', `${provider.name} does not work in the browser's own session.`)

  const attachFrame = async (blank?: string) => {
    const iframe = options.mount()
    return frames.attach({ iframe, domains: provider.domains, jar: config.jar, onClose: drop, ...(blank ? { blank } : {}) }).catch((error: unknown) => {
      iframe.remove()
      throw error
    })
  }

  // Only the configured service can open here. The work page stays attached and no agent runs in this one.
  const refresh = (report: (state: RefreshState) => void) => {
    const iframe = options.mount()
    let closed = false
    let release = () => iframe.remove()
    const close = () => {
      if (closed) return
      closed = true
      release()
    }
    const failed = (error?: unknown) => {
      if (closed) return
      report(errorCode(error) === 'denied' ? 'denied' : 'unavailable')
      close()
    }
    void frames.attach({ iframe, domains: provider.domains, jar: config.jar, onClose: failed }).then(async page => {
      if (closed) return page.close()
      const stop = page.onDocument(origin => {
        if (origin && !closed) report(origin === provider.origin ? 'service' : 'other-origin')
      })
      release = () => {
        stop()
        page.close()
      }
      await page.goto(provider.appUrl)
    }).catch(failed)
    return close
  }

  const notAllowed = () => siteError('denied', `Running code on ${provider.name} was not allowed.`)

  const whoami = async ({ bridge }: Held) => {
    try {
      await bridge.call('whoami', [])
      setStatus('ready')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'signed-out') setStatus('signed-out')
      throw error
    }
  }

  const attach = async (): Promise<Held> => {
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
      const bridge = createBridge({ page, provider, folder: config.folder, schedule, refresh: blank && provider.refresh ? refresh : undefined })
      const made = { page, bridge, reader: null, dropped: false }
      await whoami(made)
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

  return {
    call: (op, args) => run(bridge => bridge.call(op, args)),
    list: (prefix, onProgress) => run(bridge => bridge.list(prefix, onProgress)),
    read,
    upload: (path, data, uploadOptions) => run(bridge => bridge.upload(path, data, uploadOptions)),
    status: () => status,
    seen: seen.get,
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
        if (outcome === 'closed-early') return 'closed'
        if (outcome !== 'authed' && outcome !== 'closed') return outcome
        drop()
        return run(async () => {}, true).then((): SignInOutcome => 'authed', (): SignInOutcome => (outcome === 'authed' ? 'failed' : 'closed'))
      })
    },
    close: () => {
      cancelIdle()
      listeners.clear()
      drop()
    },
  }
}
