import type { AttachedPage } from '../../platform/port'
import type { SiteAgent, SiteProvider } from './agent'
import type { FromAgent, Hello, SiteOp, SiteOps, ToAgent } from './protocol'
import type { Schedule } from './schedule'

import { LOST, pageLost, siteError } from './protocol'
import { timer } from './schedule'
import { createUpload } from './upload'

export { UPLOAD_CHUNK } from './upload'

type Handler = { answer: (message: FromAgent) => void, lost: () => void, cancel: (reason: unknown) => void }

export type Link = { port: MessagePort, handlers: Map<number, Handler>, dead: boolean, ready: boolean, checking: boolean }

type Simple = Exclude<SiteOp, 'open' | 'begin' | 'write' | 'commit' | 'abort' | 'offset' | 'ping'>

export type Upload = (path: string, data: Blob | { size: number, stream: ReadableStream<Uint8Array> }, options?: {
  createOnly?: boolean
  signal?: AbortSignal
  onProgress?: (loaded: number) => void
}) => Promise<void>

/**
 * The service's page, reached over one port. A page counts as lost when a `document` event comes and a `ping` gets no
 * answer, or when any message waits past its deadline; each operation then goes on once more on a new install. A read to
 * Infinity cannot, since its bytes come only from the start: when it waits too long on a page that still answers a
 * `ping`, it alone ends, as `unavailable`.
 */
export type Bridge = {
  call: <K extends Simple>(op: K, args: SiteOps[K]['args']) => Promise<SiteOps[K]['value']>
  read: (path: string, start: number, end: number, signal?: AbortSignal) => ReadableStream<Uint8Array>
  upload: Upload
  close: () => void
}

/**
 * `timeoutMs` is how long any message waits for its answer, 60 s by default, and a `write` one second more per 16 KiB it
 * carries; `pingMs` the same for a `ping`, 2 s.
 */
export type BridgeOptions = {
  page: AttachedPage
  provider: Pick<SiteProvider, 'origin' | 'agent' | 'uploadChunk'>
  folder: string
  schedule?: Schedule
  timeoutMs?: number
  pingMs?: number
}

const writeDeadline = (base: number, data: Uint8Array) => base + Math.ceil(data.byteLength / 16_384) * 1_000

const AGENT_SHAPE = /^(\(|async\s*\(|async\s+function\b|function\b|(async\s+)?[A-Za-z_$][\w$]*\s*=>)/

const install = (arg: { key: string, folder: string, account?: string }, agent: SiteAgent) => {
  const listen = (event: MessageEvent) => {
    const port = event.ports[0]
    if (event.data?.type !== 'drive-site-hello' || event.data.key !== arg.key || !port) return
    removeEventListener('message', listen)
    agent(port, { folder: arg.folder, account: arg.account })
  }
  addEventListener('message', listen)
}

export const createBridge = (options: BridgeOptions): Bridge => {
  const { page, provider, folder, schedule = timer, timeoutMs = 60_000, pingMs = 2_000 } = options
  const agentSource = provider.agent.toString().trim()
  if (!AGENT_SHAPE.test(agentSource)) throw new Error(`The agent for ${provider.origin} is not an arrow function or a function expression.`)
  let nextId = 1
  let link: Promise<Link> | null = null
  let current: Link | null = null
  let account: string | undefined
  let closed = false

  const lose = (target: Link) => {
    if (target.dead) return
    target.dead = true
    target.port.close()
    if (current === target) {
      current = null
      link = null
    }
    for (const handler of [...target.handlers.values()]) handler.lost()
    target.handlers.clear()
  }

  const ask = (target: Link, message: ToAgent, transfer: Transferable[] = [], ms = timeoutMs, late = () => lose(target)) =>
    new Promise<FromAgent>((resolve, reject) => {
      if (target.dead) return reject(LOST)
      const stop = schedule(late, ms)
      const settle = () => {
        stop()
        target.handlers.delete(message.id)
      }
      target.handlers.set(message.id, {
        answer: reply => {
          settle()
          resolve(reply)
        },
        lost: () => {
          stop()
          reject(LOST)
        },
        cancel: reason => {
          settle()
          reject(reason)
        },
      })
      target.port.postMessage(message, transfer)
    })

  const request = async (target: Link, message: ToAgent & { op: SiteOp }, transfer: Transferable[] = [], ms = timeoutMs) => {
    const answer = await ask(target, message, transfer, ms)
    if (!('ok' in answer)) throw siteError('unavailable', 'The page answered out of turn.')
    if (!answer.ok) throw siteError(answer.code, answer.message)
    return answer.value
  }

  const ping = (target: Link) => request(target, { id: nextId++, op: 'ping', args: [] }, [], pingMs).catch(() => {})

  const connect = async (): Promise<Link> => {
    const channel = new MessageChannel()
    const made: Link = { port: channel.port1, handlers: new Map(), dead: false, ready: false, checking: false }
    current = made
    channel.port1.onmessage = (event: MessageEvent<FromAgent>) => made.handlers.get(event.data?.id)?.answer(event.data)
    const key = crypto.randomUUID()
    try {
      await page.evaluate(`(${install.toString()})(${JSON.stringify({ key, folder, account })}, (${agentSource}))`)
      await page.post({ type: 'drive-site-hello', key } satisfies Hello, provider.origin, [channel.port2])
    } catch (error) {
      const replaced = made.dead
      lose(made)
      throw replaced ? LOST : error
    }
    made.ready = true
    return made
  }

  const live = (): Promise<Link> => {
    if (closed) return Promise.reject(siteError('unavailable', 'This storage was closed.'))
    link ??= connect()
    return link
  }

  const stopDocuments = page.onDocument(() => {
    const target = current
    if (!target || target.checking) return
    if (!target.ready) return lose(target)
    target.checking = true
    void ping(target).then(() => {
      target.checking = false
    })
  })

  /** A link for attempt `attempt`: on the retry, a page that cannot be installed again counts as lost. */
  const linkFor = (attempt: number) =>
    live().catch((error: unknown) => {
      throw attempt > 0 && error !== LOST ? pageLost('The page in the frame could not be installed again.') : error
    })

  const retried = async <T>(run: (target: Link) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run(await linkFor(attempt))
      } catch (error) {
        if (error !== LOST) throw error
        if (attempt > 0) throw pageLost('The page in the frame was lost again during the same operation.')
      }
    }
  }

  const read: Bridge['read'] = (path, start, end, signal) => {
    let at = start
    let losses = 0
    let opened: { target: Link, id: number } | null = null

    const open = async () => {
      const target = await linkFor(losses)
      if (target.dead) throw LOST
      const id = nextId++
      target.port.postMessage({ id, op: 'open', args: [path, at, end] } satisfies ToAgent)
      opened = { target, id }
      return opened
    }

    const stop = (reason?: unknown) => {
      if (!opened) return
      const { target, id } = opened
      opened = null
      target.handlers.get(id)?.cancel(reason)
      if (!target.dead) target.port.postMessage({ id, type: 'cancel' } satisfies ToAgent)
    }

    // Ends this read if the pull that waited too long still does once the page answered a ping: a chunk may have come since.
    const stalled = ({ target, id }: { target: Link, id: number }) => {
      const waiting = target.handlers.get(id)
      void ping(target).then(() => {
        if (target.handlers.get(id) === waiting) stop(siteError('unavailable', 'The file stopped arriving.'))
      })
    }

    signal?.addEventListener('abort', () => stop(signal.reason), { once: true })

    return new ReadableStream<Uint8Array>({
      pull: async controller => {
        signal?.throwIfAborted()
        for (;;) {
          try {
            const reading = opened ?? await open()
            const answer = await ask(reading.target, { id: reading.id, type: 'pull' }, [], timeoutMs, end === Infinity ? () => stalled(reading) : undefined)
            if ('ok' in answer) {
              opened = null
              throw answer.ok ? siteError('unavailable', 'The page answered out of turn.') : siteError(answer.code, answer.message)
            }
            if (answer.type === 'end') {
              opened = null
              controller.close()
            } else {
              at += answer.data.byteLength
              controller.enqueue(answer.data)
            }
            return
          } catch (error) {
            if (error !== LOST) throw error
            opened = null
            if (++losses > 1) throw pageLost('The page in the frame was lost again during the same read.')
          }
        }
      },
      cancel: () => stop(),
    })
  }

  return {
    call: async (op, args) => {
      const value = await retried(target => request(target, { id: nextId++, op, args }))
      if (op === 'whoami') account = value as string
      return value as never
    },
    read,
    upload: createUpload({
      chunkSize: provider.uploadChunk,
      retried,
      request: (target, op, args, transfer) =>
        request(target, { id: nextId++, op, args }, transfer, op === 'write' ? writeDeadline(timeoutMs, args[2] as Uint8Array) : timeoutMs),
    }),
    close: () => {
      closed = true
      stopDocuments()
      if (current) lose(current)
    },
  }
}
