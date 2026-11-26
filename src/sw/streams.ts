import type { InlineType } from '../domain/sniff'
import type { FromWorker, Lost, ToPort, ToWorker } from './protocol'

import { isInlineType } from '../domain/sniff'
import { disposition } from './disposition'
import { DOWNLOAD_PREFIX, MEDIA_PREFIX } from './protocol'
import { parseRange } from './range'

export type StreamRequest = { url: string, range: string | null, clientId: string, destination: string }

export type Streams = {
  /** `clientId` is the window that sent the message; a `media` token answers only that window's requests. */
  handle: (message: ToWorker, port?: MessagePort, clientId?: string) => void
  /** The answer for a request under one of the two prefixes, `null` for any other path. */
  respond: (request: StreamRequest) => Promise<Response> | null
}

export type StreamOptions = {
  /** How long an opened `dl` token waits for its request, 30 s by default. */
  forgetMs?: number
  /** How long a body runs with no `ping` from any page, 11 minutes by default. */
  silentMs?: number
  /** Posts to a window by its client id. Without it a `media` token this worker does not hold is never asked for again. */
  post?: (clientId: string, message: Lost) => void
  /** How long a request for a `media` token waits for its window to open it again after `lost`, 3 s by default. */
  lostMs?: number
}

type Link = { port: MessagePort, handlers: Map<number, (message: ToPort) => void> }

type Waiting = { name: string, size: number | null, link: Link, forget: ReturnType<typeof setTimeout> }

type Media = { mime: InlineType, size: number, link: Link, clientId: string }

type Running = { token: string, hush: () => void, fail: () => void }

const MEDIA_DESTINATIONS = new Set(['', 'image', 'audio', 'video'])

const answer = (status: number) => Promise.resolve(new Response(null, { status }))

const linkOf = (port: MessagePort): Link => {
  const handlers = new Map<number, (message: ToPort) => void>()
  port.onmessage = (event: MessageEvent<ToPort>) => handlers.get(event.data?.id)?.(event.data)
  return { port, handlers }
}

export const createStreams = (options: StreamOptions = {}): Streams => {
  const forgetMs = options.forgetMs ?? 30_000
  const silentMs = options.silentMs ?? 11 * 60_000
  const lostMs = options.lostMs ?? 3_000
  const waiting = new Map<string, Waiting>()
  const media = new Map<string, Media>()
  const recovering = new Map<string, { promise: Promise<void>, wake: () => void }>()
  const running = new Set<Running>()
  let nextId = 1

  const forget = (token: string) => {
    const entry = waiting.get(token)
    if (!entry) return
    clearTimeout(entry.forget)
    waiting.delete(token)
  }

  const body = (token: string, link: Link, start: number, end: number | null): ReadableStream<Uint8Array> => {
    const id = nextId++
    const post = (message: FromWorker) => link.port.postMessage(message)
    let resume: (() => void) | null = null
    let quiet: ReturnType<typeof setTimeout> | undefined
    let done = false
    let live: Running | null = null
    const settle = () => {
      const wake = resume
      resume = null
      wake?.()
    }
    const finish = () => {
      done = true
      clearTimeout(quiet)
      if (live) running.delete(live)
      link.handlers.delete(id)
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
        live = { token, hush, fail }
        running.add(live)
        hush()
        link.handlers.set(id, message => {
          if (done) return
          if (message.type === 'chunk') {
            controller.enqueue(message.data)
            settle()
          } else if (message.type === 'end') {
            controller.close()
            finish()
          } else {
            fail()
          }
        })
        post({ type: 'read', id, start, end })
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
    if (!entry) return answer(404)
    forget(token)
    const headers = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': disposition(entry.name),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'default-src \'none\'; sandbox',
      'Cache-Control': 'no-store',
    })
    if (entry.size !== null) headers.set('Content-Length', String(entry.size))
    return Promise.resolve(new Response(body(token, entry.link, 0, null), { status: 200, headers }))
  }

  const close = (token: string) => {
    forget(token)
    media.delete(token)
    for (const live of [...running]) if (live.token === token) live.fail()
  }

  const recover = (token: string, clientId: string): Promise<void> => {
    const key = `${token} ${clientId}`
    const known = recovering.get(key)
    if (known) return known.promise
    let wake = () => {}
    const promise = new Promise<void>(resolve => {
      const timer = setTimeout(() => wake(), lostMs)
      wake = () => {
        clearTimeout(timer)
        recovering.delete(key)
        resolve()
      }
    })
    recovering.set(key, { promise, wake })
    options.post?.(clientId, { type: 'lost', token })
    return promise
  }

  const inline = async (token: string, request: StreamRequest): Promise<Response> => {
    if (!MEDIA_DESTINATIONS.has(request.destination)) return answer(403)
    if (!media.has(token) && request.clientId && options.post) await recover(token, request.clientId)
    const entry = media.get(token)
    if (!entry || entry.clientId !== request.clientId) return answer(404)
    const range = parseRange(request.range, entry.size)
    const headers = new Headers({
      'Content-Type': entry.mime,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'default-src \'none\'; sandbox',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    })
    if (range === 'unsatisfiable') {
      headers.set('Content-Range', `bytes */${entry.size}`)
      headers.set('Content-Length', '0')
      return new Response(null, { status: 416, headers })
    }
    const { start, end } = range === 'whole' ? { start: 0, end: entry.size } : range
    headers.set('Content-Length', String(end - start))
    if (range !== 'whole') headers.set('Content-Range', `bytes ${start}-${end - 1}/${entry.size}`)
    return new Response(body(token, entry.link, start, end), { status: range === 'whole' ? 200 : 206, headers })
  }

  const open = (message: Extract<ToWorker, { type: 'open' }>, port: MessagePort, clientId: string | undefined) => {
    if (message.route === 'dl') {
      forget(message.token)
      const forgetting = setTimeout(() => forget(message.token), forgetMs)
      waiting.set(message.token, { name: message.name, size: message.size, link: linkOf(port), forget: forgetting })
    } else if (message.route === 'media') {
      if (!clientId || !isInlineType(message.mime) || !Number.isSafeInteger(message.size) || message.size < 0) return
      media.set(message.token, { mime: message.mime, size: message.size, link: linkOf(port), clientId })
      port.addEventListener('close', () => {
        if (media.get(message.token)?.link.port === port) close(message.token)
      })
      recovering.get(`${message.token} ${clientId}`)?.wake()
    }
    port.postMessage({ type: 'ready' } satisfies FromWorker)
  }

  return {
    handle: (message, port, clientId) => {
      if (message?.type === 'ping') {
        for (const live of running) live.hush()
      } else if (message?.type === 'close') {
        close(message.token)
      } else if (message?.type === 'open' && port) {
        open(message, port, clientId)
      }
    },
    respond: request => {
      const path = new URL(request.url).pathname
      if (path.startsWith(MEDIA_PREFIX)) return inline(path.slice(MEDIA_PREFIX.length).split('/')[0] ?? '', request)
      if (!path.startsWith(DOWNLOAD_PREFIX)) return null
      return download(path.slice(DOWNLOAD_PREFIX.length).split('/')[0] ?? '')
    },
  }
}
