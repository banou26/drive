import type { AttachedPage } from '../../platform/port'
import type { RawEntry } from '../raw'
import type { SiteProvider } from './agent'
import type { FromAgent, Hello, RefreshState, SiteOp, SiteOps, ToAgent } from './protocol'
import type { Schedule } from './schedule'

import { LOST, pageLost, siteError } from './protocol'
import { timer } from './schedule'
import { createUpload } from './upload'

export { UPLOAD_CHUNK } from './upload'

type Handler = { answer: (message: FromAgent) => void, lost: () => void, cancel: (reason: unknown) => void }

export type Link = {
  port: MessagePort
  handlers: Map<number, Handler>
  dead: boolean
  ready: boolean
  checking: boolean
  stopRefresh?: () => void
}

type Simple = Exclude<SiteOp, 'open' | 'begin' | 'write' | 'commit' | 'abort' | 'offset' | 'ping'>

export type Upload = (path: string, data: Blob | { size: number, stream: ReadableStream<Uint8Array> }, options?: {
  createOnly?: boolean
  signal?: AbortSignal
  onProgress?: (loaded: number) => void
}) => Promise<void>

/**
 * The service's page, reached over one port. A page counts as lost when a `document` event comes and a `ping` gets no
 * answer, or when any message waits past its deadline; each operation then goes on once more on a new install.
 */
export type Bridge = {
  call: <K extends Simple>(op: K, args: SiteOps[K]['args']) => Promise<SiteOps[K]['value']>
  list: (prefix: string, onProgress?: (entries: readonly RawEntry[]) => void) => Promise<RawEntry[]>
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
  refresh?: (report: (state: RefreshState) => void) => () => void
  schedule?: Schedule
  timeoutMs?: number
  pingMs?: number
}

const writeDeadline = (base: number, data: Uint8Array) => base + Math.ceil(data.byteLength / 16_384) * 1_000

const AGENT_SHAPE = /^(\(|async\s*\(|async\s+function\b|function\b|(async\s+)?[A-Za-z_$][\w$]*\s*=>)/

const install = (arg: { key: string, folder: string }, agent: (port: MessagePort, options: { folder: string }) => void) => {
  const listen = (event: MessageEvent) => {
    const port = event.ports[0]
    if (event.data?.type !== 'drive-site-hello' || event.data.key !== arg.key || !port) return
    removeEventListener('message', listen)
    agent(port, { folder: arg.folder })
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
  let closed = false

  const lose = (target: Link) => {
    if (target.dead) return
    target.dead = true
    target.stopRefresh?.()
    target.port.close()
    if (current === target) {
      current = null
      link = null
    }
    for (const handler of [...target.handlers.values()]) handler.lost()
    target.handlers.clear()
  }

  const ask = (
    target: Link,
    message: ToAgent,
    transfer: Transferable[] = [],
    ms = timeoutMs,
    onProgress?: (entries: readonly RawEntry[]) => void,
  ) =>
    new Promise<FromAgent>((resolve, reject) => {
      if (target.dead) return reject(LOST)
      let stop = schedule(() => lose(target), ms)
      const settle = () => {
        stop()
        target.handlers.delete(message.id)
      }
      target.handlers.set(message.id, {
        answer: reply => {
          if ('type' in reply && reply.type === 'progress') {
            stop()
            stop = schedule(() => lose(target), ms)
            onProgress?.(reply.entries)
            return
          }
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

  const request = async (
    target: Link,
    message: ToAgent & { op: SiteOp },
    transfer: Transferable[] = [],
    ms = timeoutMs,
    onProgress?: (entries: readonly RawEntry[]) => void,
  ) => {
    const answer = await ask(target, message, transfer, ms, onProgress)
    if (!('ok' in answer)) throw siteError('unavailable', 'The page answered out of turn.')
    if (!answer.ok) throw siteError(answer.code, answer.message)
    return answer.value
  }

  const connect = async (): Promise<Link> => {
    const channel = new MessageChannel()
    const made: Link = { port: channel.port1, handlers: new Map(), dead: false, ready: false, checking: false }
    current = made
    const report = (state: RefreshState) => made.port.postMessage({ type: 'refresh', state })
    channel.port1.onmessage = ({ data }: MessageEvent<FromAgent | 'refresh' | 'refreshed'>) => {
      if (made.dead) return
      if (data === 'refresh') {
        if (!options.refresh) return report('denied')
        made.stopRefresh ??= options.refresh(report)
      } else if (data === 'refreshed') {
        made.stopRefresh?.()
        made.stopRefresh = undefined
      } else made.handlers.get(data?.id)?.answer(data)
    }
    const key = crypto.randomUUID()
    try {
      await page.evaluate(`(${install.toString()})(${JSON.stringify({ key, folder })}, (${agentSource}))`)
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
    void request(target, { id: nextId++, op: 'ping', args: [] }, [], pingMs).catch(() => {}).finally(() => {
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

    signal?.addEventListener('abort', () => stop(signal.reason), { once: true })

    return new ReadableStream<Uint8Array>({
      pull: async controller => {
        signal?.throwIfAborted()
        for (;;) {
          try {
            const { target, id } = opened ?? await open()
            const answer = await ask(target, { id, type: 'pull' })
            if ('ok' in answer) {
              opened = null
              throw answer.ok ? siteError('unavailable', 'The page answered out of turn.') : siteError(answer.code, answer.message)
            }
            if (answer.type === 'end') {
              opened = null
              controller.close()
            } else if (answer.type === 'chunk') {
              at += answer.data.byteLength
              controller.enqueue(answer.data)
            } else {
              opened = null
              throw siteError('unavailable', 'The page answered out of turn.')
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
    call: (op, args) => retried(target => request(target, { id: nextId++, op, args })) as never,
    list: (prefix, onProgress) =>
      retried(target => request(target, { id: nextId++, op: 'list', args: [prefix] }, [], timeoutMs, onProgress)) as Promise<RawEntry[]>,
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
