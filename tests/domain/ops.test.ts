// Every device deletes the snapshots `dominates` ranks lower, so it must be a strict order everyone computes alike.
import type { Covers } from '../../src/domain/ops'

import { describe, expect, test } from 'vite-plus/test'

import { dominates } from '../../src/domain/ops'

const snapshot = (path: string, covers: Covers) => ({ path, covers })

const TABLE = [
  snapshot('v2/snap/a', {}),
  snapshot('v2/snap/b', { w1: 1 }),
  snapshot('v2/snap/c', { w1: 1 }),
  snapshot('v2/snap/d', { w1: 2 }),
  snapshot('v2/snap/e', { w2: 1 }),
  snapshot('v2/snap/f', { w1: 2, w2: 1 }),
  snapshot('v2/snap/g', { w1: 1, w2: 0 }),
  snapshot('v2/snap/h', { w1: 1, w2: 3 }),
]

describe('dominates', () => {
  test('is irreflexive', () => {
    expect(TABLE.filter(x => dominates(x, x))).toEqual([])
  })

  test('is antisymmetric', () => {
    expect(TABLE.flatMap(x => TABLE.filter(y => dominates(x, y) && dominates(y, x)))).toEqual([])
  })

  test('is transitive', () => {
    const broken = TABLE.flatMap(x => TABLE.flatMap(y => TABLE.filter(z =>
      dominates(x, y) && dominates(y, z) && !dominates(x, z))))
    expect(broken).toEqual([])
  })

  test.for([
    ['more covers win', 'd', 'b', true],
    ['less covers lose', 'b', 'd', false],
    ['any covers beat none', 'b', 'a', true],
    ['incomparable covers in one direction', 'd', 'e', false],
    ['incomparable covers in the other', 'e', 'd', false],
    ['more for every writer wins', 'f', 'd', true],
    ['more for one writer and less for another loses', 'd', 'h', false],
    ['equal covers: the greater path wins', 'c', 'b', true],
    ['equal covers: the smaller path loses', 'b', 'c', false],
    ['a missing writer counts as 0', 'g', 'b', true],
    ['a missing writer counts as 0 the other way', 'b', 'g', false],
  ] as const)('%s', ([, a, b, expected]) => {
    const find = (name: string) => TABLE.find(x => x.path === `v2/snap/${name}`) ?? snapshot('', {})
    expect(dominates(find(a), find(b))).toBe(expected)
  })
})
