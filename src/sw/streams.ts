import type { FromWorker, ToPort, ToWorker } from './protocol'

import { disposition } from './disposition'
import { DOWNLOAD_PREFIX, MEDIA_PREFIX } from './protocol'

export type StreamRequest = { url: string, range: string | null, clientId: string, destination: string }

export type Streams = {
  handle: (message: ToWorker, port?: MessagePort, clientId?: string) => void
  /** The answer for a request under one of the two prefixes, `null` for any other path. */
  respond: (request: StreamRequest) => Promise<Response> | null
}

export type StreamOptions = {
  /** How long an opened `dl` token waits for its request, 30 s by default. */
  forgetMs?: number
  /** How long a `dl` body runs with no `ping` from any page, 11 minutes by default. */
  silentMs?: number
}

type Waiting = { name: string, size: number | null, port: MessagePort, forget: ReturnType<typeof setTimeout> }

type Running = { hush: () => void, fail: () => void }

const notFound = () => Promise.resolve(new Response(null, { status: 404 }))

export const createStreams = (options: StreamOptions = {}): Streams => {
  const forgetMs = options.forgetMs ?? 30_000
  const silentMs = options.silentMs ?? 11 * 60_000
  const waiting = new Map<string, Waiting>()
  const running = new Map<string, Running>()
  let nextId = 1

  const forget = (token: string) => {
    const entry = waiting.get(token)
    if (!entry) return
    clearTimeout(entry.forget)
    waiting.delete(token)
  }

  const stream = (token: string, entry: Waiting): ReadableStream<Uint8Array> => {
    const { port } = entry
    const id = nextId++
    const post = (message: FromWorker) => port.postMessage(message)
    let resume: (() => void) | null = null
    let quiet: ReturnType<typeof setTimeout> | undefined
    let done = false
    const settle = () => {
      const wake = resume
      resume = null
      wake?.()
    }
    const finish = () => {
      done = true
      clearTimeout(quiet)
      running.delete(token)
      port.onmessage = null
      settle()
    }
    return new ReadableStream<Uint8Array>({
      start: controller => {
        const fail = () => {
          if (done) return
          controller.error(new Error('The download stopped.'))
          finish()
        }
        const hush = () => {
          clearTimeout(quiet)
          quiet = setTimeout(fail, silentMs)
        }
        running.set(token, { hush, fail })
        hush()
        port.onmessage = (event: MessageEvent<ToPort>) => {
          const message = event.data
          if (done || message?.id !== id) return
          if (message.type === 'chunk') {
            controller.enqueue(message.data)
            settle()
          } else if (message.type === 'end') {
            controller.close()
            finish()
          } else {
            fail()
          }
        }
        post({ type: 'read', id, start: 0, end: null })
      },
      pull: () => {
        if (done) return
        return new Promise<void>(resolve => {
          resume = resolve
          post({ type: 'pull', id })
        })
      },
      cancel: () => {
        if (done) return
        post({ type: 'cancel', id })
        finish()
      },
    })
  }

  const download = (token: string): Promise<Response> => {
    const entry = waiting.get(token)
    if (!entry) return notFound()
    forget(token)
    const headers = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(entry.name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'default-src \'none\'; sandbox',
      'Cache-Control': 'no-store',
    })
    if (entry.size !== null) headers.set('Content-Length', String(entry.size))
    return Promise.resolve(new Response(stream(token, entry), { status: 200, headers }))
  }

  return {
    handle: (message, port) => {
      if (message?.type === 'ping') {
        for (const live of running.values()) live.hush()
      } else if (message?.type === 'close') {
        forget(message.token)
        running.get(message.token)?.fail()
      } else if (message?.type === 'open' && message.route === 'dl' && port) {
        forget(message.token)
        const forgetting = setTimeout(() => forget(message.token), forgetMs)
        waiting.set(message.token, { name: message.name, size: message.size, port, forget: forgetting })
        port.postMessage({ type: 'ready' } satisfies FromWorker)
      }
    },
    respond: request => {
      const path = new URL(request.url).pathname
      if (path.startsWith(MEDIA_PREFIX)) return notFound()
      if (!path.startsWith(DOWNLOAD_PREFIX)) return null
      return download(path.slice(DOWNLOAD_PREFIX.length).split('/')[0] ?? '')
    },
  }
}
