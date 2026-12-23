// An agent reaches the service's page only as its source text, so one that leans on anything outside its own body
// works in every test that calls it directly and fails in the real page. This rebuilds it where nothing else exists.
import type { SiteAgent } from '../../../src/backends/site/agent'
import type { FromAgent, ToAgent } from '../../../src/backends/site/protocol'

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createContext, runInContext } from 'node:vm'

import { afterEach, expect, test } from 'vite-plus/test'

import { createBridge } from '../../../src/backends/site/bridge'
import { GOOGLE_DRIVE } from '../../../src/backends/site/google'
import { GOOGLE_PHOTOS } from '../../../src/backends/site/google-photos'
import { ONEDRIVE } from '../../../src/backends/site/onedrive'
import { PROVIDERS } from '../../../src/backends/site/providers'
import { readerAgent } from '../../../src/backends/site/reader'
import { readAll } from '../../../src/crypto/bytes'
import { memoryAgent } from './memory-provider'
import { mount } from './rig'
import { createFakeFrames } from '../../fake/frames'
import { ACCOUNTS, createGoogleService, USERCONTENT } from '../../fake/google-service'
import { createMemoryService, SERVICE_ORIGIN } from '../../fake/memory-service'
import { createOnedriveService, LOGIN_LIVE, ONEDRIVE_ORIGIN } from '../../fake/onedrive-service'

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

const ROOT = resolve(import.meta.dirname, '../../..')
const AGENT_SHAPE = /^(\(|async\s*\(|async\s+function\b|function\b|(async\s+)?[A-Za-z_$][\w$]*\s*=>)/

/** The names a module declares or imports at its top level, which its agent's source must not name. */
const outerNames = (file: string) => {
  const source = readFileSync(join(ROOT, file), 'utf8')
  const declared = [...source.matchAll(/^(?:export\s+)?(?:const|let|function|type)\s+([A-Za-z_$][\w$]*)/gm)].map(match => match[1] ?? '')
  const imported = [...source.matchAll(/^import\s+(?:type\s+)?\{([^}]*)\}/gm)].flatMap(match => (match[1] ?? '').split(',').map(name => name.trim().split(/\s+as\s+/).at(-1) ?? ''))
  return [...declared, ...imported].filter(Boolean)
}

const AGENTS: Array<[string, SiteAgent, string]> = [
  ...[...PROVIDERS.values()].map(provider => [provider.id, provider.agent, `src/backends/site/${provider.id.split('-')[0]}.ts`] as [string, SiteAgent, string]),
  [GOOGLE_PHOTOS.id, GOOGLE_PHOTOS.agent, 'src/backends/site/google-photos.ts'],
  ['the reader', readerAgent, 'src/backends/site/reader.ts'],
]

test('every production provider\'s agent and the reader agent is one function that names nothing of its module', () => {
  expect(AGENTS.map(([name]) => name)).toEqual(['google-drive', 'onedrive', 'google-photos', 'the reader'])
  for (const [name, agent, file] of AGENTS) {
    const source = agent.toString().trim()
    expect(AGENT_SHAPE.test(source), name).toBe(true)
    expect(typeof runInContext(`(${source})`, createContext({})), name).toBe('function')
    const named = outerNames(file).filter(outer => new RegExp(`(?<![\\w$.'"])${outer.replace(/\$/g, '\\$')}(?![\\w$])`).test(source))
    expect(named, name).toEqual([])
  }
})

test('the Google agent and the reader agent, rebuilt in pages holding only a page\'s globals, store, list and read back a file', async () => {
  const google = createGoogleService()
  const fake = createFakeFrames({ network: google.handle })
  await fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  const page = await fake.frames.attach({ iframe: mount(), domains: GOOGLE_DRIVE.domains, jar: 'persistent', blank: `${GOOGLE_DRIVE.origin}/` })
  const bridge = createBridge({ page, provider: GOOGLE_DRIVE, folder: 'Apps/Drive' })
  const call = bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>
  const readerPage = await fake.frames.attach({ iframe: mount(), domains: GOOGLE_DRIVE.domains, jar: 'persistent', blank: `${USERCONTENT}/` })
  const reader = createBridge({ page: readerPage, provider: { origin: USERCONTENT, agent: readerAgent }, folder: '' })
  try {
    expect(await call('whoami', [])).toBe('perm-0123')
    const upload = await call('begin', ['notes/a.txt', 5]) as string
    await call('write', [upload, 0, new TextEncoder().encode('hello')])
    await call('commit', [upload])
    expect(google.files()).toEqual(['Apps/Drive/notes/a.txt'])
    expect(await call('list', ['notes'])).toMatchObject([{ path: 'notes/a.txt', size: 5 }])
    const reference = await call('locate', ['notes/a.txt'])
    expect(reference).toMatchObject({ size: 5 })
    const unlocked = await call('unlock', [reference])
    const url = GOOGLE_DRIVE.reader?.url(unlocked) ?? ''
    expect(new TextDecoder().decode(await readAll(reader.read(url, 1, 4)))).toBe('ell')
    await expect(readAll(bridge.read('notes/a.txt', 0, 5))).rejects.toMatchObject({ code: 'unavailable' })
  } finally {
    bridge.close()
    reader.close()
    fake.closeAll()
  }
})

test('the reader agent answers an error that is not its own with a fixed line that carries nothing of it', async () => {
  const body = new ReadableStream<Uint8Array>({ pull: controller => controller.error(new TypeError('secret body text')) })
  const agent = rebuild(readerAgent, async () => new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-3/4', 'content-length': '4' } }))
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  agent(channel.port2, { folder: '' })
  const reading = talk(channel.port1).open([`${USERCONTENT}/download?id=x`, 0, 4])
  expect(await reading.pull()).toMatchObject({ ok: false, code: 'unavailable', message: 'The file could not be read.' })
})

test('the Google agent takes a DOMException, whose code is a number, for an error that is not its own', async () => {
  // A sandboxed document refuses its cookies with a SecurityError, a DOMException whose `code` is 18.
  const document = {
    get cookie(): string {
      throw new DOMException('secret cookie text', 'SecurityError')
    },
  }
  const context = createContext({ fetch: () => Promise.reject(new Error('unused')), MessageChannel, URL, URLSearchParams, document })
  const agent = runInContext(`(${GOOGLE_DRIVE.agent.toString()})`, context) as SiteAgent
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  agent(channel.port2, { folder: 'Drive' })
  expect(new DOMException('x', 'SecurityError').code).toBe(18)
  expect(await talk(channel.port1).op('whoami', [])).toEqual({ id: expect.any(Number), ok: false, code: 'unavailable', message: 'Google Drive answered something Drive does not read.' })
})

test('the reader agent takes a DOMException, whose code is a number, for an error that is not its own', async () => {
  const body = new ReadableStream<Uint8Array>({ pull: controller => controller.error(new DOMException('secret body text', 'AbortError')) })
  const agent = rebuild(readerAgent, async () => new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-3/4', 'content-length': '4' } }))
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  agent(channel.port2, { folder: '' })
  const reading = talk(channel.port1).open([`${USERCONTENT}/download?id=x`, 0, 4])
  expect(new DOMException('x', 'AbortError').code).toBe(20)
  expect(await reading.pull()).toEqual({ id: expect.any(Number), ok: false, code: 'unavailable', message: 'The file could not be read.' })
})

test('the OneDrive agent, rebuilt in a page holding only a page\'s globals, stores, lists and reads back a file', async () => {
  const onedrive = createOnedriveService()
  const fake = createFakeFrames({ network: onedrive.handle })
  await fake.visit(`${LOGIN_LIVE}/signin`, { method: 'POST' })
  await fake.visit(`${ONEDRIVE_ORIGIN}/`)
  const page = await fake.frames.attach({ iframe: mount(), domains: ONEDRIVE.domains, jar: 'persistent', blank: `${ONEDRIVE.origin}/` })
  const bridge = createBridge({ page, provider: ONEDRIVE, folder: 'Apps/Drive' })
  const call = bridge.call as unknown as (op: string, args: unknown[]) => Promise<unknown>
  try {
    expect(await call('whoami', [])).toBe('od-drive-0123')
    const upload = await call('begin', ['notes/a.txt', 5]) as string
    await call('write', [upload, 0, new TextEncoder().encode('hello')])
    await call('commit', [upload])
    expect(onedrive.files()).toEqual(['Apps/Drive/notes/a.txt'])
    expect(await call('list', ['notes'])).toMatchObject([{ path: 'notes/a.txt', size: 5 }])
    expect(new TextDecoder().decode(await readAll(bridge.read('notes/a.txt', 1, 4)))).toBe('ell')
  } finally {
    bridge.close()
    fake.closeAll()
  }
})

test('the OneDrive agent takes a DOMException on localStorage for an error that is not its own', async () => {
  const localStorage = {
    get length(): number {
      throw new DOMException('secret storage text', 'SecurityError')
    },
  }
  const context = createContext({
    fetch: async (url: string) => {
      if (url.endsWith('/_api/v2.0/drive')) {
        return new Response(JSON.stringify({ id: 'od-drive-0123', webUrl: `${ONEDRIVE_ORIGIN}/personal/0123456789abcdef/Documents` }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error('unused')
    },
    MessageChannel,
    URL,
    URLSearchParams,
    localStorage,
  })
  const agent = runInContext(`(${ONEDRIVE.agent.toString()})`, context) as SiteAgent
  const channel = new MessageChannel()
  ports.push(channel.port1, channel.port2)
  agent(channel.port2, { folder: 'Drive' })
  expect(new DOMException('x', 'SecurityError').code).toBe(18)
  const answer = await talk(channel.port1).op('size', ['a.txt'])
  expect(answer).toEqual({
    id: expect.any(Number),
    ok: false,
    code: 'unavailable',
    message: 'OneDrive storage is blocked in this frame.',
  })
  expect(JSON.stringify(answer)).not.toContain('secret')
})
