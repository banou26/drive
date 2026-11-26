// The merge rules are what lets every device fold the same ops to the same state with no coordination.
import type { Op } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { apply, emptyRegisters, surviving } from '../../src/domain/merge'

const s = (ms: number, writer = 'writer01') => `${String(ms).padStart(15, '0')}0000${writer}`

const name = (stamp: string, v: string, id = 'f1'): Op => ({ s: stamp, e: 'file', id, g: 'name', v })
const dead = (stamp: string, id = 'f1'): Op => ({ s: stamp, e: 'file', id, g: 'dead', v: true })
const replica = (stamp: string, k: string, locator: string | null): Op =>
  ({ s: stamp, e: 'content', id: 'c1', g: 'replica', k, v: locator ? { locator, encrypted: true, storedSize: 1 } : null })

const fold = (ops: Op[]) => {
  const registers = emptyRegisters()
  apply(registers, ops)
  return surviving(registers).sort((a, b) => (a.s < b.s ? -1 : 1))
}

const rows: { rule: string, ops: Op[], survivors: Op[] }[] = [
  { rule: 'the greater stamp wins a register', ops: [name(s(1), 'old'), name(s(2), 'new')], survivors: [name(s(2), 'new')] },
  {
    rule: 'the writer breaks a tie on (ms, counter)',
    ops: [name(s(1, 'writer0a'), 'a'), name(s(1, 'writer0b'), 'b')],
    survivors: [name(s(1, 'writer0b'), 'b')],
  },
  { rule: 'an equal stamp is the same op', ops: [name(s(1), 'x'), name(s(1), 'x')], survivors: [name(s(1), 'x')] },
  { rule: 'dead removes the entity registers', ops: [name(s(1), 'x'), dead(s(2))], survivors: [dead(s(2))] },
  { rule: 'dead wins over a later stamp', ops: [dead(s(1)), name(s(5), 'again')], survivors: [dead(s(1))] },
  { rule: 'of two dead ops the greater stamp stays', ops: [dead(s(1)), dead(s(3))], survivors: [dead(s(3))] },
  { rule: 'dead touches only its own entity', ops: [name(s(1), 'x', 'f2'), dead(s(2))], survivors: [name(s(1), 'x', 'f2'), dead(s(2))] },
  {
    rule: 'replica registers are keyed by backend',
    ops: [replica(s(1), 'fkn', 'a'), replica(s(2), 's3', 'b'), replica(s(3), 'fkn', null)],
    survivors: [replica(s(2), 's3', 'b'), replica(s(3), 'fkn', null)],
  },
]

describe('apply', () => {
  test.for(rows)('$rule, in either order', ({ ops, survivors }) => {
    expect(fold(ops)).toEqual(survivors)
    expect(fold([...ops].reverse())).toEqual(survivors)
  })

  test('answers the entities whose registers changed', () => {
    const registers = emptyRegisters()
    expect([...apply(registers, [name(s(2), 'x'), name(s(1), 'y', 'f2')])]).toEqual(['file\0f1', 'file\0f2'])
    expect([...apply(registers, [name(s(1), 'older')])]).toEqual([])
    expect([...apply(registers, [name(s(2), 'x')])]).toEqual([])
    expect([...apply(registers, [dead(s(3))])]).toEqual(['file\0f1'])
    expect([...apply(registers, [name(s(9), 'late'), dead(s(4))])]).toEqual([])
  })

  test('surviving holds every live op and every dead op', () => {
    const registers = emptyRegisters()
    apply(registers, [name(s(1), 'x'), dead(s(2), 'f2'), replica(s(3), 'fkn', 'a')])
    expect(surviving(registers).length).toBe(3)
    expect(registers.dead.has('file\0f2')).toBe(true)
  })
})
