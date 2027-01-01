// The bridge carries every byte of a site storage over one port into the service's page, and that page can be replaced,
// stall or die at any moment: each operation must still deliver exact bytes, in order, a bounded amount at a time,
// send no byte the service already took, and give up rather than wait or loop when the page is gone for good.
import type { SiteProvider } from '../../../src/backends/site/agent'
import type { AttachedPage } from '../../../src/platform/port'
import type { BridgeRig } from './rig'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createBridge, UPLOAD_CHUNK } from '../../../src/backends/site/bridge'
import { concat, readAll } from '../../../src/crypto/bytes'
import { firstDifference, patterned } from '../../pattern'
import { MEMORY_PROVIDER } from './memory-provider'
import { bridgeRig, settle, until } from './rig'

const MIB = 1_048_576
const PING = 2_000
const DEADLINE = 60_000

afterEach(() => {
  vi.restoreAllMocks()
})

const setup = () => bridgeRig()

/** Lets each PUT of a chunk take a few turns of the event loop, so writes sent together would overlap in the service. */
const slowWrites = (service: BridgeRig['service'], also: (count: number) => void | 'hang' = () => {}) => {
  service.state.onWrite = async count => {
    if (also(count) === 'hang') return 'hang'
    for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve))
  }
}

const stored = (rig: BridgeRig, path: string) => {
  const bytes = rig.service.bytes(path)
  return bytes ? [bytes.byteLength, firstDifference(bytes)] : null
}

const asStream = (size: number) => ({ size, stream: new Blob([patterned(size)]).stream() })

describe('uploads', () => {
  test('a 20 MiB upload arrives intact in 8 MiB chunks, one write in flight at a time', async () => {
    const rig = await setup()
    slowWrites(rig.service)
    const loaded: number[] = []
    await rig.bridge.upload('big.bin', new Blob([patterned(20 * MIB)]), { onProgress: value => loaded.push(value) })
    expect(loaded).toEqual([UPLOAD_CHUNK, 2 * UPLOAD_CHUNK, 20 * MIB])
    expect([rig.service.state.writes, rig.service.state.mostWriting]).toEqual([3, 1])
    expect(stored(rig, 'Drive/big.bin')).toEqual([20 * MIB, -1])
  })

  test('a stream whose page is lost during a write goes on from the offset the service holds, sending the lost chunk again', async () => {
    const rig = await setup()
    const evaluates = rig.fake.counts.evaluates
    slowWrites(rig.service, count => {
      if (count !== 2) return
      rig.fake.navigate()
      return 'hang'
    })
    const { error } = await settle(rig.bridge.upload('lost.bin', asStream(20 * MIB)), rig.timers, PING)
    expect(error).toBe(undefined)
    expect([rig.service.state.writes, rig.service.state.taken, rig.service.state.begins]).toEqual([4, 20 * MIB, 1])
    expect(rig.fake.counts.evaluates).toBe(evaluates + 1)
    expect(stored(rig, 'Drive/lost.bin')).toEqual([20 * MIB, -1])
  })

  test('a stream whose chunk the service took before the page was lost does not send that chunk again', async () => {
    const rig = await setup()
    rig.service.state.onTaken = count => {
      if (count === 2) rig.fake.navigate()
    }
    const { error } = await settle(rig.bridge.upload('taken.bin', asStream(20 * MIB)), rig.timers, PING)
    expect(error).toBe(undefined)
    expect([rig.service.state.writes, rig.service.state.taken]).toEqual([3, 20 * MIB])
    expect(stored(rig, 'Drive/taken.bin')).toEqual([20 * MIB, -1])
  })

  test('a page lost after begin answered and before any write landed goes on from offset 0', async () => {
    const rig = await setup()
    slowWrites(rig.service, count => {
      if (count !== 1) return
      rig.fake.navigate()
      return 'hang'
    })
    const { error } = await settle(rig.bridge.upload('first.bin', asStream(20 * MIB)), rig.timers, PING)
    expect(error).toBe(undefined)
    expect([rig.service.state.writes, rig.service.state.taken, rig.service.state.begins]).toEqual([4, 20 * MIB, 1])
    expect(stored(rig, 'Drive/first.bin')).toEqual([20 * MIB, -1])
  })

  test('a page lost before begin answered starts the upload again, even from a stream', async () => {
    const rig = await setup()
    rig.service.state.onBegin = count => {
      if (count === 1) rig.fake.navigate()
    }
    const { error } = await settle(rig.bridge.upload('begin.bin', asStream(9 * MIB)), rig.timers, PING)
    expect(error).toBe(undefined)
    expect([rig.service.state.begins, rig.service.state.taken]).toEqual([2, 9 * MIB])
    expect(stored(rig, 'Drive/begin.bin')).toEqual([9 * MIB, -1])
  })

  test('when the service forgot the upload, a Blob starts again from begin and a stream rejects unavailable', async () => {
    const blob = await setup()
    slowWrites(blob.service, count => {
      if (count !== 2) return
      blob.service.forget()
      blob.fake.navigate()
      return 'hang'
    })
    const sent = await settle(blob.bridge.upload('blob.bin', new Blob([patterned(20 * MIB)])), blob.timers, PING)
    expect(sent.error).toBe(undefined)
    expect([blob.service.state.begins, blob.service.state.writes]).toEqual([2, 5])
    expect(stored(blob, 'Drive/blob.bin')).toEqual([20 * MIB, -1])

    const stream = await setup()
    slowWrites(stream.service, count => {
      if (count !== 2) return
      stream.service.forget()
      stream.fake.navigate()
      return 'hang'
    })
    const refused = await settle(stream.bridge.upload('stream.bin', asStream(20 * MIB)), stream.timers, PING)
    expect(refused.error).toMatchObject({ code: 'unavailable' })
    expect(stream.service.files()).toEqual([])
  })

  test('a second lost page in the same upload rejects unavailable, and no file is made', async () => {
    const rig = await setup()
    slowWrites(rig.service, () => rig.fake.navigate())
    const { error } = await settle(rig.bridge.upload('twice.bin', new Blob([patterned(9 * MIB)])), rig.timers, PING)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(rig.service.state.writes).toBe(2)
    expect(rig.service.files()).toEqual([])
  })

  test('a document event for a page whose agent still answers changes nothing and retries nothing', async () => {
    const rig = await setup()
    const evaluates = rig.fake.counts.evaluates
    slowWrites(rig.service, count => {
      if (count === 2) rig.fake.spurious()
    })
    await rig.bridge.upload('spurious.bin', asStream(20 * MIB))
    expect([rig.service.state.writes, rig.service.state.taken, rig.service.state.begins]).toEqual([3, 20 * MIB, 1])
    expect(rig.fake.counts.evaluates).toBe(evaluates)
    expect(rig.timers.live()).toEqual([])
  })
})

describe('reads', () => {
  test('a ranged read answers exactly its bytes, and the service serves only that range', async () => {
    const rig = await setup()
    await rig.bridge.upload('range.bin', new Blob([patterned(3 * MIB)]))
    rig.service.state.served = 0
    const bytes = await readAll(rig.bridge.read('range.bin', 1_000_000, 2_500_000))
    expect([bytes.byteLength, firstDifference(bytes, 1_000_000)]).toEqual([1_500_000, -1])
    expect(rig.service.state.ranges.at(-1)).toBe('1000000-2500000')
    expect(rig.service.state.served).toBe(1_500_000)
  })

  test('the page answers one chunk of at most 1 MiB per pull, with never more than one pull outstanding', async () => {
    const rig = await setup()
    await rig.bridge.upload('pulls.bin', new Blob([patterned(5 * MIB + 7)]))
    const posts = vi.spyOn(MessagePort.prototype, 'postMessage')
    const sizes: number[] = []
    const reader = rig.bridge.read('pulls.bin', 0, 5 * MIB + 7).getReader()
    for (let next = await reader.read(); !next.done; next = await reader.read()) sizes.push(next.value.byteLength)
    let outstanding = 0
    const seen: number[] = []
    for (const [message] of posts.mock.calls) {
      const type = (message as { type?: string } | null)?.type
      if (type === 'pull') outstanding++
      if (type === 'chunk' || type === 'end') outstanding--
      if (type === 'pull' || type === 'chunk' || type === 'end') seen.push(outstanding)
    }
    expect([sizes.reduce((sum, size) => sum + size, 0), sizes.every(size => size > 0 && size <= MIB)]).toEqual([5 * MIB + 7, true])
    expect(seen.length).toBe(2 * (sizes.length + 1))
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([0, 1])
  })

  test('cancelling a read stops the service\'s stream', async () => {
    const rig = await setup()
    await rig.bridge.upload('cancel.bin', new Blob([patterned(6 * MIB)]))
    rig.service.state.served = 0
    const reader = rig.bridge.read('cancel.bin', 0, 6 * MIB).getReader()
    await reader.read()
    await reader.cancel()
    expect(await until(() => rig.service.state.cancelled === 1)).toBe(true)
    expect(rig.service.state.served).toBeLessThan(6 * MIB)
  })

  const rest = async (reader: ReadableStreamDefaultReader<Uint8Array>, parts: Uint8Array[]) => {
    for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(next.value)
    return concat(parts)
  }

  test('a lost page in the middle of a read goes on from the next byte once, and the bytes are intact', async () => {
    const rig = await setup()
    await rig.bridge.upload('read.bin', new Blob([patterned(5 * MIB)]))
    const evaluates = rig.fake.counts.evaluates
    const reader = rig.bridge.read('read.bin', 100, 5 * MIB).getReader()
    const parts = [(await reader.read()).value!]
    rig.fake.navigate()
    const { value: bytes } = await settle(rest(reader, parts), rig.timers, PING)
    expect([bytes?.byteLength, firstDifference(bytes!, 100)]).toEqual([5 * MIB - 100, -1])
    expect(rig.fake.counts.evaluates).toBe(evaluates + 1)
  })

  test('a document event in the middle of a read, while the agent still answers, retries nothing', async () => {
    const rig = await setup()
    await rig.bridge.upload('still.bin', new Blob([patterned(5 * MIB)]))
    const evaluates = rig.fake.counts.evaluates
    const opens = rig.service.state.ranges.length
    const reader = rig.bridge.read('still.bin', 0, 5 * MIB).getReader()
    const parts = [(await reader.read()).value!]
    rig.fake.spurious()
    const bytes = await rest(reader, parts)
    expect([bytes.byteLength, firstDifference(bytes)]).toEqual([5 * MIB, -1])
    expect([rig.fake.counts.evaluates, rig.service.state.ranges.length]).toEqual([evaluates, opens + 1])
  })

  test('a second lost page in the same read rejects unavailable', async () => {
    const rig = await setup()
    await rig.bridge.upload('read2.bin', new Blob([patterned(5 * MIB)]))
    const reader = rig.bridge.read('read2.bin', 0, 5 * MIB).getReader()
    await reader.read()
    rig.fake.navigate()
    expect((await settle(reader.read(), rig.timers, PING)).error).toBe(undefined)
    rig.fake.navigate()
    const { error } = await settle(rest(reader, []), rig.timers, PING)
    expect(error).toMatchObject({ code: 'unavailable' })
  })
})

describe('deadlines', () => {
  test('a request the service never answers counts as a lost page, and the call goes on once on a new install', async () => {
    const rig = await setup()
    const evaluates = rig.fake.counts.evaluates
    let stalls = 0
    rig.service.state.stall = request => new URL(request.url).pathname === '/api/children' && stalls++ === 0
    const call = rig.bridge.call('size', ['none.txt'])
    expect(await until(() => rig.service.state.stalled === 1)).toBe(true)
    const { value, error } = await settle(call, rig.timers, DEADLINE, 1)
    expect([value, error]).toEqual([null, undefined])
    expect(rig.fake.counts.evaluates).toBe(evaluates + 1)
  })

  test('a service that never answers rejects unavailable after two deadlines', async () => {
    const rig = await setup()
    rig.service.state.stall = request => new URL(request.url).pathname === '/api/children'
    const { error } = await settle(rig.bridge.call('size', ['none.txt']), rig.timers, DEADLINE)
    expect(error).toMatchObject({ code: 'unavailable', lost: true })
    expect(rig.service.state.stalled).toBe(2)
  })
})

test('an agent written as a method shorthand is refused when the bridge is made, naming its provider', () => {
  const page = { onDocument: () => () => {} } as unknown as AttachedPage
  const make = (agent: unknown) => () => createBridge({ page, provider: { ...MEMORY_PROVIDER, origin: 'https://shaped.test', agent: agent as SiteProvider['agent'] }, folder: 'Drive' })
  const holder = { agent(port: MessagePort) {
    port.close()
  } }
  const shorthand: unknown = Object.getOwnPropertyDescriptor(holder, 'agent')?.value
  expect(String(shorthand).startsWith('agent(')).toBe(true)
  expect(make(shorthand)).toThrow('The agent for https://shaped.test is not an arrow function or a function expression.')
  const shapes = [
    (port: MessagePort) => port.close(),
    async (port: MessagePort) => port.close(),
    function (port: MessagePort) {
      port.close()
    },
    MEMORY_PROVIDER.agent,
  ]
  for (const agent of shapes) expect(make(agent)).not.toThrow()
})

test('a call answers what the agent answered, and a missing object is null', async () => {
  const rig = await setup()
  expect(await rig.bridge.call('whoami', [])).toBe('me')
  expect(await rig.bridge.call('size', ['none.txt'])).toBe(null)
})

test('list forwards progress batches and resets the inactivity deadline on each batch', async () => {
  const listeners = new Set<(event: { origin: string, data: unknown, ports: readonly MessagePort[] }) => void>()
  let agentPort: MessagePort | null = null
  const timers: Array<{ run: () => void, ms: number, live: boolean }> = []
  const schedule = (run: () => void, ms: number) => {
    const entry = { run, ms, live: true }
    timers.push(entry)
    return () => { entry.live = false }
  }
  const page = {
    backend: 'cloud',
    goto: async () => {},
    evaluate: async () => {},
    post: async (_message: unknown, _origin: string, transfer?: Transferable[]) => {
      agentPort = transfer?.[0] as MessagePort
      agentPort.start()
    },
    onMessage: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onDocument: () => () => {},
    allow: async () => true,
    close: () => {},
  } as AttachedPage
  const bridge = createBridge({
    page,
    provider: { ...MEMORY_PROVIDER, agent: () => {} },
    folder: 'Drive',
    schedule,
    timeoutMs: DEADLINE,
  })
  const batches: string[][] = []
  let settled = false
  const listing = bridge.list('/', entries => batches.push(entries.map(entry => entry.path))).finally(() => {
    settled = true
  })
  expect(await until(() => agentPort !== null)).toBe(true)
  let requestId = 0
  const port = agentPort as unknown as MessagePort
  port.onmessage = ({ data }: MessageEvent<{ id: number }>) => { requestId = data.id }
  expect(await until(() => requestId !== 0)).toBe(true)

  const firstTimer = timers[0]!
  port.postMessage({ id: requestId, type: 'progress', entries: [{ path: 'a.txt', size: 1, modified: 1 }] })
  expect(await until(() => batches.length === 1)).toBe(true)
  expect(firstTimer.live).toBe(false)
  expect(settled).toBe(false)

  const secondTimer = timers[1]!
  expect(secondTimer.live).toBe(true)
  port.postMessage({ id: requestId, type: 'progress', entries: [{ path: 'b.txt', size: 2, modified: 2 }] })
  expect(await until(() => batches.length === 2)).toBe(true)
  expect(secondTimer.live).toBe(false)
  expect(timers[2]?.live).toBe(true)

  port.postMessage({
    id: requestId,
    ok: true,
    value: [
      { path: 'a.txt', size: 1, modified: 1 },
      { path: 'b.txt', size: 2, modified: 2 },
    ],
  })
  const result = await listing
  expect(batches).toEqual([['a.txt'], ['b.txt']])
  expect(result.map(entry => entry.path)).toEqual(['a.txt', 'b.txt'])
  bridge.close()
  port.close()
})
