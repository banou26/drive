// Stamps decide every register, so their string order has to be the (ms, counter, writer) order on every device.
import { describe, expect, test } from 'vite-plus/test'

import { createClock, newWriterId } from '../../src/domain/clock'

const parts = (stamp: string) => ({
  ms: Number(stamp.slice(0, 15)),
  counter: parseInt(stamp.slice(15, 19), 36),
  writer: stamp.slice(19),
})

const tupleOrder = (a: string, b: string) => {
  const x = parts(a)
  const y = parts(b)
  if (x.ms !== y.ms) return x.ms - y.ms
  if (x.counter !== y.counter) return x.counter - y.counter
  return x.writer < y.writer ? -1 : x.writer > y.writer ? 1 : 0
}

describe('createClock', () => {
  test('string order equals (ms, counter, writer) order', () => {
    const writers = ['aaaaaaaa', 'aaaaaaab', 'zzzzzzzz', 'AAAAAAAA', '_-_-_-_-']
    const stamps: string[] = []
    for (const writer of writers) {
      const clock = createClock(writer)
      for (const wall of [0, 0, 5, 5, 5, 1_700_000_000_000, 1_700_000_000_000, 999_999_999_999_999]) {
        stamps.push(clock.next(wall))
      }
    }
    const byString = [...stamps].sort()
    const byTuple = [...stamps].sort(tupleOrder)
    expect(byString).toEqual(byTuple)
  })

  test('the format is 15 digits, 4 base36 digits, then the writer', () => {
    const clock = createClock('writer01')
    clock.next(1_700_000_000_000)
    expect(clock.next(1_700_000_000_000)).toBe('0017000000000000001writer01')
  })

  test('stays monotonic when the wall clock goes back', () => {
    const clock = createClock('writer01')
    const stamps = [5_000, 4_000, 3_000, 5_000, 6_000, 1].map(wall => clock.next(wall))
    expect([...stamps].sort()).toEqual(stamps)
    expect(new Set(stamps).size).toBe(stamps.length)
    expect(parts(stamps[1] ?? '')).toEqual({ ms: 5_000, counter: 1, writer: 'writer01' })
    expect(parts(stamps[4] ?? '')).toEqual({ ms: 6_000, counter: 0, writer: 'writer01' })
  })

  test('observe raises the clock above everything seen', () => {
    const local = createClock('aaaaaaaa')
    const remote = createClock('zzzzzzzz')
    local.next(1_000)
    const seen = remote.next(9_000)
    local.observe(seen)
    const next = local.next(1_000)
    expect(next > seen).toBe(true)
    expect(parts(next)).toEqual({ ms: 9_000, counter: 1, writer: 'aaaaaaaa' })
  })

  test('observe of an older stamp changes nothing', () => {
    const clock = createClock('aaaaaaaa')
    clock.next(9_000)
    clock.observe(createClock('zzzzzzzz').next(1_000))
    expect(parts(clock.next(9_000))).toEqual({ ms: 9_000, counter: 1, writer: 'aaaaaaaa' })
  })

  test('a counter past four base36 digits moves ms forward', () => {
    const clock = createClock('aaaaaaaa')
    clock.observe(`${String(7_000).padStart(15, '0')}zzzzbbbbbbbb`)
    const next = clock.next(7_000)
    expect(parts(next)).toEqual({ ms: 7_001, counter: 0, writer: 'aaaaaaaa' })
    expect(next > `${String(7_000).padStart(15, '0')}zzzzbbbbbbbb`).toBe(true)
  })
})

test('newWriterId is 16 characters of base64url', () => {
  const ids = Array.from({ length: 50 }, newWriterId)
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/)
  expect(new Set(ids).size).toBe(ids.length)
})
