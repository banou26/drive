import type { Context } from 'node:vm'

import type { AttachedPage, Platform, SignInWindow } from '../../src/platform/port'

import { createContext, runInContext } from 'node:vm'

import { platformError } from '../../src/platform/port'

/** The network as the service's page sees it: `signedIn` is whether the frame's cookie jar holds a session. */
export type PageFetch = (request: Request, jar: { signedIn: boolean }) => Promise<Response>

type PageEvent = { data: unknown, origin: string, ports: MessagePort[] }

type Doc = { context: Context, listeners: Set<(event: PageEvent) => void>, ports: MessagePort[] }

type Page = { page: AttachedPage, navigate: () => void, spurious: () => void, die: () => void, closed: () => boolean }

const APP_ORIGIN = 'https://drive.fkn.app'

/**
 * `Platform['frames']` for node. Every document of an attached page is a `node:vm` context of its own, and `evaluate`
 * rebuilds a function there from its source, or runs a string there as an expression, so code that reaches outside
 * itself fails as in a page. An iframe element is attached once, as on the cloud.
 */
export const createFakeFrames = (options: { origin: string, fetch: PageFetch, extension?: boolean }) => {
  const jar = { signedIn: true }
  const counts = { attaches: 0, evaluates: 0, windows: 0 }
  let declined = false
  const pages: Page[] = []
  const iframes = new Set<HTMLIFrameElement>()

  const gone = () => platformError('unavailable', 'frame: the attachment ended')

  const document = (app: { listeners: Set<(event: PageEvent) => void> }): Doc => {
    const listeners = new Set<(event: PageEvent) => void>()
    const context = createContext({
      fetch: (input: string, init?: RequestInit) => options.fetch(new Request(new URL(input, options.origin), init), { ...jar }),
      MessageChannel,
      ReadableStream,
      crypto,
      addEventListener: (type: string, listener: (event: PageEvent) => void) => {
        if (type === 'message') listeners.add(listener)
      },
      removeEventListener: (type: string, listener: (event: PageEvent) => void) => {
        if (type === 'message') listeners.delete(listener)
      },
      parent: {
        postMessage: (data: unknown) => {
          for (const listener of app.listeners) listener({ data: structuredClone(data), origin: options.origin, ports: [] })
        },
      },
    })
    return { context, listeners, ports: [] }
  }

  const attach = (iframe: HTMLIFrameElement): Page => {
    if (iframes.has(iframe)) throw platformError('unavailable', 'cloud.attachFrame: this iframe is already attached; use a fresh iframe')
    iframes.add(iframe)
    counts.attaches++
    const messages = new Set<(event: PageEvent) => void>()
    const documents = new Set<() => void>()
    let doc = document({ listeners: messages })
    let closed = false
    let dead = false
    const live = () => {
      if (closed || dead) throw gone()
    }
    const navigate = () => {
      for (const port of doc.ports) port.close()
      doc = document({ listeners: messages })
      for (const listener of [...documents]) listener()
    }
    const page: AttachedPage = {
      backend: 'cloud',
      goto: async () => {
        live()
        navigate()
      },
      evaluate: async <R, A>(run: ((arg: A) => R | Promise<R>) | string, arg?: A): Promise<R> => {
        live()
        counts.evaluates++
        if (typeof run === 'string') return structuredClone(await (runInContext(run, doc.context) as R | Promise<R>))
        const rebuilt = runInContext(`(${run.toString()})`, doc.context) as (arg: A) => R | Promise<R>
        return structuredClone(await rebuilt(structuredClone(arg) as A))
      },
      post: async (message, targetOrigin, transfer = []) => {
        if (closed) throw gone()
        if (dead || new URL(targetOrigin).origin !== options.origin) return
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
    const made = { page, navigate, spurious, die, closed: () => closed }
    pages.push(made)
    return made
  }

  const frames: Platform['frames'] = {
    extension: () => options.extension ?? false,
    warm: () => {},
    attach: async ({ iframe }) => attach(iframe).page,
    window: async (): Promise<SignInWindow> => {
      counts.windows++
      let close = () => {}
      const closed = new Promise<void>(resolve => {
        close = resolve
      })
      return { closed, close: async () => close(), has: async () => jar.signedIn }
    },
  }

  const latest = () => {
    const page = pages.findLast(each => !each.closed())
    if (!page) throw new Error('No page is attached.')
    return page
  }

  return {
    frames,
    counts,
    /** A new document in the latest live page: what was installed is gone, and `document` listeners fire. */
    navigate: () => latest().navigate(),
    /** A `document` event for the document the page already holds, which still runs what was installed. */
    spurious: () => latest().spurious(),
    /** The latest page stops delivering anything, and its calls reject, with no `document` event. */
    die: () => latest().die(),
    signOut: () => {
      jar.signedIn = false
    },
    signIn: () => {
      jar.signedIn = true
    },
    /** Every later `allow` answers `false`. */
    decline: () => {
      declined = true
    },
    open: () => pages.filter(each => !each.closed()).length,
    closeAll: () => {
      for (const each of pages) each.page.close()
    },
  }
}

export type FakeFrames = ReturnType<typeof createFakeFrames>
