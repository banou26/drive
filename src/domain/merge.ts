import type { Op } from './ops'

import { entityKey, registerKey } from './ops'

/** The folded state of a set of ops. `live` holds the winning op per register, `dead` the `dead` op per entity. */
export type Registers = {
  live: Map<string, Op>
  dead: Map<string, Op>
  byEntity: Map<string, Set<string>>
}

export const emptyRegisters = (): Registers => ({ live: new Map(), dead: new Map(), byEntity: new Map() })

const kill = (registers: Registers, entity: string, op: Op) => {
  for (const register of registers.byEntity.get(entity) ?? []) registers.live.delete(register)
  registers.byEntity.delete(entity)
  registers.dead.set(entity, op)
}

/** Folds `ops` into `registers` in place and answers the entity keys whose projection may have changed. */
export const apply = (registers: Registers, ops: Iterable<Op>): Set<string> => {
  const touched = new Set<string>()
  for (const op of ops) {
    const entity = entityKey(op)
    const dead = registers.dead.get(entity)
    if (dead) {
      if (op.g === 'dead' && op.s > dead.s) registers.dead.set(entity, op)
      continue
    }
    if (op.g === 'dead') {
      kill(registers, entity, op)
      touched.add(entity)
      continue
    }
    const register = registerKey(op)
    const current = registers.live.get(register)
    if (current && current.s >= op.s) continue
    registers.live.set(register, op)
    const keys = registers.byEntity.get(entity) ?? new Set()
    keys.add(register)
    registers.byEntity.set(entity, keys)
    touched.add(entity)
  }
  return touched
}

/** The winning op of every live register of one entity. */
export const registersOf = (registers: Registers, entity: string): Op[] =>
  [...(registers.byEntity.get(entity) ?? [])].flatMap(register => registers.live.get(register) ?? [])

/** Every live op and every `dead` op: the body of a snapshot. */
export const surviving = (registers: Registers): Op[] => [...registers.live.values(), ...registers.dead.values()]
