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

/** Resolves on the next `load` of `iframe` that is not of `about:blank`. */
const loaded = (iframe: HTMLIFrameElement) =>
  new Promise<void>(resolve => {
    const listen = () => {
      if (iframe.contentWindow?.location.href === 'about:blank') return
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
        return structuredClone(await (realm().eval(source) as R | Promise<R>))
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
    attach: async ({ iframe }) => {
      if (attached.has(iframe)) throw platformError('unavailable', 'frame: this iframe is already attached; use a fresh iframe')
      attached.add(iframe)
      const done = loaded(iframe)
      iframe.src = '/__site/app'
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
      return {
        closed,
        close: async () => opened.close(),
        has: async selector => !opened.closed && opened.document.querySelector(selector) !== null,
      }
    },
  }

  return {
    frames,
    controls: {
      /** Loads the latest attached frame's page again: whatever was installed in it is gone. */
      reloadSiteFrame: () => [...live].at(-1)?.contentWindow?.location.reload(),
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
