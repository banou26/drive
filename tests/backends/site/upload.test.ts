// An upload through a page that can be lost must never take a slow link for a lost page, never fail on the write the
// lost page made after all, and never send a whole file again when only the answer to its commit was lost.
import { expect, test } from 'vite-plus/test'

import { bridgeRig, settle, until } from './rig'

const MIB = 1_048_576
const PING = 2_000

const byteAt = (offset: number) => (offset * 17 + Math.floor(offset / 4_096)) & 255
const patterned = (size: number) => Uint8Array.from({ length: size }, (_, index) => byteAt(index))
const firstDifference = (bytes: Uint8Array) => bytes.findIndex((byte, index) => byte !== byteAt(index))
const asStream = (size: number) => ({ size, stream: new Blob([patterned(size)]).stream() })

test('a write the lost page made lands after the resume asked, and the resend it refuses asks the offset once more', async () => {
  const rig = await bridgeRig()
  let release = () => {}
  const late = new Promise<void>(resolve => {
    release = resolve
  })
  let landed = false
  rig.service.state.onTaken = count => {
    if (count === 2) landed = true
  }
  rig.service.state.onWrite = async count => {
    if (count === 2) {
      rig.fake.navigate()
      await late
    }
    if (count === 3) {
      release()
      await until(() => landed)
    }
  }
  const { error } = await settle(rig.bridge.upload('late.bin', asStream(20 * MIB)), rig.timers, PING)
  expect(error).toBe(undefined)
  expect([rig.service.state.writes, rig.service.state.taken, rig.service.state.begins]).toEqual([4, 20 * MIB, 1])
  const bytes = rig.service.bytes('Drive/late.bin')
  expect([bytes?.byteLength, firstDifference(bytes!)]).toEqual([20 * MIB, -1])
})

test('a resend the service refuses twice after a lost page rejects, and no file is made', async () => {
  let puts = 0
  const rig = await bridgeRig({
    wrap: fetch => async (request, jar) => {
      if (request.method === 'PUT' && ++puts > 2) return new Response(null, { status: 409 })
      return fetch(request, jar)
    },
  })
  rig.service.state.onWrite = async count => {
    if (count !== 2) return
    rig.fake.navigate()
    return 'hang'
  }
  const { error } = await settle(rig.bridge.upload('refused.bin', asStream(20 * MIB)), rig.timers, PING)
  expect(error).toMatchObject({ code: 'unavailable' })
  expect([puts, rig.service.files()]).toEqual([4, []])
})

test('a write waits 60 s and one second more per 16 KiB it carries, so 60 s of silence does not lose the page', async () => {
  const rig = await bridgeRig()
  rig.service.state.onWrite = () => 'hang'
  const evaluates = rig.fake.counts.evaluates
  const upload = rig.bridge.upload('slow.bin', new Blob([patterned(8 * MIB)]))
  upload.catch(() => {})
  expect(await until(() => rig.service.state.writes === 1)).toBe(true)
  expect(rig.timers.live().map(timer => timer.ms)).toEqual([572_000])
  rig.timers.fire(60_000)
  await until(() => rig.fake.counts.evaluates > evaluates, 50)
  expect([rig.fake.counts.evaluates, rig.service.state.writes]).toEqual([evaluates, 1])

  const small = rig.bridge.upload('small.bin', new Blob([patterned(20_000)]))
  small.catch(() => {})
  expect(await until(() => rig.service.state.writes === 2)).toBe(true)
  expect(rig.timers.live().map(timer => timer.ms)).toEqual([572_000, 62_000])
})

const commitLost = async (data: (size: number) => Blob | { size: number, stream: ReadableStream<Uint8Array> }) => {
  let lose = () => {}
  const rig = await bridgeRig({
    wrap: fetch => async (request, jar) => {
      const response = await fetch(request, jar)
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/commit')) lose()
      return response
    },
  })
  lose = () => rig.fake.navigate()
  const result = await settle(rig.bridge.upload('done.bin', data(20 * MIB)), rig.timers, PING)
  return { rig, ...result }
}

test.for([
  ['a Blob', (size: number) => new Blob([patterned(size)])],
  ['a stream', asStream],
] as const)('%s whose commit landed while its answer was lost is not sent again', async ([, data]) => {
  const { rig, error } = await commitLost(data)
  expect(error).toBe(undefined)
  expect([rig.service.state.begins, rig.service.state.writes, rig.service.state.taken]).toEqual([1, 3, 20 * MIB])
  const bytes = rig.service.bytes('Drive/done.bin')
  expect([bytes?.byteLength, firstDifference(bytes!)]).toEqual([20 * MIB, -1])
})

test.for([
  ['a Blob', (size: number) => new Blob([patterned(size)]), undefined, -1],
  ['a stream', asStream, 'unavailable', 1],
] as const)('%s the service forgot part way is not taken for done because a file of its size was already there', async ([, data, code, differsAt]) => {
  const rig = await bridgeRig()
  await rig.bridge.upload('same.bin', new Blob([new Uint8Array(20 * MIB)]))
  const before = rig.service.state.writes
  rig.service.state.onWrite = count => {
    if (count !== before + 2) return
    rig.service.forget()
    rig.fake.navigate()
    return 'hang'
  }
  const { error } = await settle(rig.bridge.upload('same.bin', data(20 * MIB)), rig.timers, PING)
  expect((error as { code?: string } | undefined)?.code).toBe(code)
  const bytes = rig.service.bytes('Drive/same.bin')
  expect([bytes?.byteLength, firstDifference(bytes!)]).toEqual([20 * MIB, differsAt])
})
