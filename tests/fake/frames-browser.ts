import type { SiteProvider } from '../../src/backends/site/agent'
import type { AttachedPage, Platform, SignInWindow } from '../../src/platform/port'

import { platformError } from '../../src/platform/port'
import { MEMORY_PROVIDER } from '../backends/site/memory-provider'

/** The memory provider for the page's own origin, where `tests/e2e/server.mjs` serves the fake service under `/__site/`. */
export const browserMemoryProvider = (): SiteProvider => ({
  ...MEMORY_PROVIDER,
  origin: location.origin,
  appUrl: `${location.origin}/__site/app`,
  signInUrl: `${location.origin}/__site/sign-in`,
  domains: [location.hostname],
})

type Realm = Window & { eval: (source: string) => unknown }

const gone = () => platformError('unavailable', 'frame: the attachment ended')

let asked = 0

/** Runs `source` in `target`, a window on another origin whose document carries the eval channel. */
const remote = <R>(target: Window, source: string, ms: number) =>
  new Promise<R>((resolve, reject) => {
    const id = ++asked
    const timer = setTimeout(() => {
      removeEventListener('message', listen)
      reject(gone())
    }, ms)
    const listen = (event: MessageEvent) => {
      if (event.source !== target || event.data?.type !== 'drive-fake-eval-result' || event.data.id !== id) return
      clearTimeout(timer)
      removeEventListener('message', listen)
      if (event.data.ok) resolve(event.data.value as R)
      else reject(new Error(event.data.message))
    }
    addEventListener('message', listen)
    target.postMessage({ type: 'drive-fake-eval', id, source }, '*')
  })

const sameOrigin = (target: Window) => {
  try {
    return target.location.origin === location.origin
  } catch {
    return false
  }
}

/** Resolves on the next `load` of `iframe` that is not of `about:blank`. */
const loaded = (iframe: HTMLIFrameElement) =>
  new Promise<void>(resolve => {
    const listen = () => {
      let href = ''
      try {
        href = iframe.contentWindow?.location.href ?? ''
      } catch {}
      if (href === 'about:blank') return
      iframe.removeEventListener('load', listen)
      resolve()
    }
    iframe.addEventListener('load', listen)
  })

const pollMs = 100

/**
 * `Platform['frames']` for the test build. The service's pages are on this origin, so `evaluate` runs in the frame's own
 * realm. A window opens only inside a trusted event's dispatch, as the strictest popup rule allows.
 */
export const createBrowserFrames = () => {
  const attached = new WeakSet<HTMLIFrameElement>()
  const live = new Set<HTMLIFrameElement>()
  let declined = false
  let extension = false

  const pageOf = (iframe: HTMLIFrameElement): AttachedPage => {
    const documents = new Set<() => void>()
    let closed = false
    const realm = () => {
      if (closed || !iframe.contentWindow) throw gone()
      return iframe.contentWindow as Realm
    }
    const reloaded = () => {
      for (const listener of [...documents]) listener()
    }
    iframe.addEventListener('load', reloaded)
    return {
      backend: 'cloud',
      goto: async url => {
        realm()
        const done = loaded(iframe)
        iframe.src = url
        await done
      },
      evaluate: async <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A): Promise<R> => {
        const source = typeof run === 'string' ? run : `(${run.toString()})(${JSON.stringify(arg) ?? 'undefined'})`
        const target = realm()
        if (!sameOrigin(target)) return remote<R>(target, source, 30_000)
        return structuredClone(await (target.eval(source) as R | Promise<R>))
      },
      post: async (message, targetOrigin, transfer = []) => realm().postMessage(message, targetOrigin, transfer),
      onMessage: listener => {
        const listen = (event: MessageEvent) => {
          if (event.source === iframe.contentWindow) listener({ origin: event.origin, data: event.data, ports: event.ports })
        }
        addEventListener('message', listen)
        return () => removeEventListener('message', listen)
      },
      onDocument: listener => {
        documents.add(listener)
        return () => {
          documents.delete(listener)
        }
      },
      allow: async () => {
        realm()
        return !declined
      },
      close: () => {
        closed = true
        live.delete(iframe)
        iframe.removeEventListener('load', reloaded)
        iframe.remove()
      },
    }
  }

  const frames: Platform['frames'] = {
    extension: () => extension,
    warm: () => {},
    attach: async ({ iframe, jar, blank }) => {
      if (attached.has(iframe)) throw platformError('unavailable', 'frame: this iframe is already attached; use a fresh iframe')
      if (blank && jar === 'native') throw platformError('invalid', 'attachFrame: blank runs on the cloud render proxy, which has no browser cookies')
      attached.add(iframe)
      const done = loaded(iframe)
      iframe.src = blank ?? '/__site/app'
      await done
      live.add(iframe)
      return pageOf(iframe)
    },
    window: async ({ url }): Promise<SignInWindow> => {
      if (!globalThis.event?.isTrusted) throw platformError('denied', 'frame: a window opens only in a click')
      const opened = open(url, '_blank', 'popup')
      if (!opened) throw platformError('denied', 'frame: the window was blocked')
      const closed = new Promise<void>(resolve => {
        const timer = setInterval(() => {
          if (!opened.closed) return
          clearInterval(timer)
          resolve()
        }, pollMs)
      })
      const has = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`
      return {
        closed,
        close: async () => opened.close(),
        has: async selector => {
          if (opened.closed) return false
          if (sameOrigin(opened)) return opened.document.querySelector(selector) !== null
          return remote<boolean>(opened, has(selector), 1_000).catch(() => false)
        },
      }
    },
  }

  return {
    frames,
    controls: {
      /** Loads the latest attached frame's page (of `origin`) again: whatever was installed in it is gone. */
      reloadSiteFrame: (origin?: string) => {
        const frames = [...live].filter(iframe => origin === undefined || new URL(iframe.src, location.href).origin === origin)
        const iframe = frames.at(-1)
        if (!iframe?.contentWindow) return
        if (sameOrigin(iframe.contentWindow)) iframe.contentWindow.location.reload()
        else iframe.setAttribute('src', iframe.getAttribute('src') ?? '')
      },
      /** Every later `allow` answers `!on`. */
      declineFrames: (on: boolean) => {
        declined = on
      },
      /** Whether `extension` answers that the FKN extension is on this page. */
      setExtension: (on: boolean) => {
        extension = on
      },
    },
  }
}
