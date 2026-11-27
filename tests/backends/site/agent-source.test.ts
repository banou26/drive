// An agent reaches the service's page only as its source text, so one that leans on anything outside its own body
// works in every test that calls it directly and fails in the real page. This rebuilds it where nothing else exists.
import type { SiteAgent } from '../../../src/backends/site/agent'
import type { FromAgent, ToAgent } from '../../../src/backends/site/protocol'

import { createContext, runInContext } from 'node:vm'

import { afterEach, expect, test } from 'vite-plus/test'

import { memoryAgent } from './memory-provider'
import { createMemoryService, SERVICE_ORIGIN } from '../../fake/memory-service'

const API = 'https://files.example.test/api'

const ports: MessagePort[] = []

afterEach(() => {
  for (const port of ports.splice(0)) port.close()
})

/** `agent` rebuilt from its source in a context holding only `fetch`, `MessageChannel` and the language's own globals. */
const rebuild = (agent: SiteAgent, fetch: (input: string, init?: RequestInit) => Promise<Response>) => {
  const context = createContext({ fetch, MessageChannel })
  return runInContext(`(${agent.toString()})`, context) as SiteAgent
}

const thrown = (run: () => void): unknown => {
  try {
    run()
    return null
  } catch (error) {
    return error
  }
}

const talk = (port: MessagePort) => {
  let nextId = 1
  const waiting = new Map<number, (answer: FromAgent) => void>()
  port.onmessage = (event: MessageEvent<FromAgent>) => waiting.get(event.data.id)?.(event.data)
  const send = (message: ToAgent, transfer: Transferable[] = []) => new Promise<FromAgent>(resolve => {
    waiting.set(message.id, resolve)
    port.postMessage(message, transfer)
  })
  return {
    op: (op: Extract<ToAgent, { op: string }>['op'], args: unknown[], transfer?: Transferable[]) => send({ id: nextId++, op, args }, transfer),
    open: (args: unknown[]) => {
      const id = nextId++
      port.postMessage({ id, op: 'open', args })
      return { pull: () => send({ id, type: 'pull' }) }
    },
  }
}

test('the memory agent, rebuilt from its source alone, stores and reads back a file', async () => {
  const service = createMemoryService()
  const agent = rebuild(memoryAgent, (input, init) => service.fetch(new Request(new URL(input, SERVICE_ORIGIN), init), { signedIn: true }))
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  agent(channel.port2, { folder: 'Apps/Drive' })
  const app = talk(channel.port1)

  expect(await app.op('whoami', [])).toEqual({ id: 1, ok: true, value: 'me' })
  const begun = await app.op('begin', ['notes/a.txt', 5])
  expect(begun).toMatchObject({ ok: true })
  const upload = (begun as { value: string }).value
  const data = new TextEncoder().encode('hello')
  expect(await app.op('write', [upload, 0, data], [data.buffer])).toMatchObject({ ok: true })
  expect(await app.op('offset', [upload])).toMatchObject({ ok: true, value: 5 })
  expect(await app.op('ping', [])).toMatchObject({ ok: true, value: null })
  expect(await app.op('commit', [upload])).toMatchObject({ ok: true })
  expect(service.files()).toEqual(['Apps/Drive/notes/a.txt'])

  const reading = app.open(['notes/a.txt', 1, 4])
  const chunk = await reading.pull()
  expect('type' in chunk && chunk.type === 'chunk' && new TextDecoder().decode(chunk.data)).toBe('ell')
  expect(await reading.pull()).toMatchObject({ type: 'end' })
  expect(await app.op('size', ['notes/missing.txt'])).toMatchObject({ ok: true, value: null })
})

test('an agent that reads a constant of its module fails there with a ReferenceError', () => {
  const leaky: SiteAgent = port => {
    port.postMessage({ base: API })
  }
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  expect(thrown(() => leaky(channel.port2, { folder: 'Drive' }))).toBe(null)
  const rebuilt = rebuild(leaky, () => Promise.reject(new Error('unused')))
  expect(thrown(() => rebuilt(channel.port2, { folder: 'Drive' }))).toMatchObject({ name: 'ReferenceError', message: 'API is not defined' })
})
