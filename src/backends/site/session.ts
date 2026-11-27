import type { SiteConfig } from '../../domain/types'
import type { AttachedPage, Platform, SignInWindow } from '../../platform/port'
import type { SiteProvider } from './agent'
import type { Bridge } from './bridge'

import type { Schedule } from './schedule'

import { createBridge } from './bridge'
import { isPageLost, siteError } from './protocol'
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
 * One service's page, attached on first use and closed after `idleMs` with nothing in flight. While the session is
 * signed out every operation rejects `denied` at once and the frame is not touched, until `signIn` finds the person
 * signed in again. A session starts signed out on a device that never signed in, so only `signIn`, which follows a
 * click, ever attaches the page there and asks to run code on it.
 */
export type SiteSession = Pick<Bridge, 'call' | 'read' | 'upload'> & {
  status: () => SiteStatus
  /** Whether the person signed in there on this device before. */
  seen: () => boolean
  subscribe: (listener: () => void) => () => void
  /** Waits for the window to show the person signed in, or to close, then asks the service again. */
  signIn: (window: SignInWindow) => Promise<boolean>
  close: () => void
}

/**
 * `mount` answers a NEW iframe element, already in the document, on every call: an attachment cannot be made twice on
 * one iframe. `pollMs` is how often `signIn` looks at the window.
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
  pollMs?: number
}

type Held = { page: AttachedPage, bridge: Bridge }

const signedOut = () => siteError('denied', 'Sign in to this storage again.')

export const createSiteSession = (options: SiteSessionOptions): SiteSession => {
  const { frames, provider, config, schedule = timer, idleMs = 5 * 60_000, pollMs = 1_000 } = options
  const seen = options.seen ?? createSeen()
  const listeners = new Set<() => void>()
  let status: SiteStatus = seen.get() ? 'unknown' : 'signed-out'
  let held: Promise<Held> | null = null
  let busy = 0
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
    void was?.then(({ page, bridge }) => {
      bridge.close()
      page.close()
    }, () => {})
  }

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
    const iframe = options.mount()
    const page = await frames.attach({ iframe, domains: provider.domains, jar: config.jar }).catch((error: unknown) => {
      iframe.remove()
      throw error
    })
    try {
      if (!await page.allow(`Keep your Drive files in your ${provider.name} storage`)) {
        setStatus('signed-out')
        throw siteError('denied', `Running code on ${provider.name} was not allowed.`)
      }
      await page.goto(provider.appUrl)
      const made = { page, bridge: createBridge({ page, provider, folder: config.folder, schedule }) }
      await whoami(made)
      return made
    } catch (error) {
      page.close()
      throw error
    }
  }

  const open = (): Promise<Held> => {
    held ??= attach().catch((error: unknown) => {
      held = null
      throw error
    })
    return held
  }

  const begin = (probe: boolean) => {
    if (status === 'signed-out' && !probe) throw signedOut()
    busy++
    cancelIdle()
  }

  const end = (error?: unknown) => {
    if ((error as { code?: unknown } | undefined)?.code === 'signed-out') setStatus('signed-out')
    if (isPageLost(error)) drop()
    if (--busy > 0) return
    cancelIdle()
    cancelIdle = schedule(drop, idleMs)
  }

  // A probe attaches and asks the service while the status stays as it is, so it turns ready only once that succeeded.
  const run = async <T>(work: (bridge: Bridge) => Promise<T>, probe = false): Promise<T> => {
    begin(probe)
    try {
      const result = await work((await open()).bridge)
      end()
      return result
    } catch (error) {
      end(error)
      throw error
    }
  }

  const read: Bridge['read'] = (path, start, stop, signal) => {
    let inner: ReadableStreamDefaultReader<Uint8Array> | null = null
    let done = false
    const finish = (error?: unknown) => {
      if (done) return
      done = true
      end(error)
    }
    return new ReadableStream<Uint8Array>({
      start: async () => {
        begin(false)
      },
      pull: async controller => {
        try {
          inner ??= (await open()).bridge.read(path, start, stop, signal).getReader()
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

  const wait = (ms: number) => new Promise<void>(resolve => {
    schedule(resolve, ms)
  })

  return {
    call: (op, args) => run(bridge => bridge.call(op, args)),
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
    signIn: async window => {
      let closed = false
      void window.closed.then(() => {
        closed = true
      })
      while (!closed && !await window.has(provider.signedIn).catch(() => false)) {
        await Promise.race([wait(pollMs), window.closed])
      }
      await window.close()
      drop()
      return run(async () => {}, true).then(() => true, () => false)
    },
    close: () => {
      cancelIdle()
      listeners.clear()
      drop()
    },
  }
}
