// A player seeks with Range requests, so each header maps to exactly the bytes it names, or to the whole body when it cannot.
import { expect, test } from 'vite-plus/test'

import { parseRange } from '../../src/sw/range'

test.for([
  [null, 100, 'whole'],
  ['', 100, 'whole'],
  ['bytes=0-9', 100, { start: 0, end: 10 }],
  ['bytes=10-19', 100, { start: 10, end: 20 }],
  ['bytes=99-99', 100, { start: 99, end: 100 }],
  ['bytes=90-1000', 100, { start: 90, end: 100 }],
  ['bytes=50-', 100, { start: 50, end: 100 }],
  ['bytes=0-', 100, { start: 0, end: 100 }],
  ['bytes=-10', 100, { start: 90, end: 100 }],
  ['bytes=-1000', 100, { start: 0, end: 100 }],
  ['BYTES=1-2', 100, { start: 1, end: 3 }],
  [' bytes=1-2 ', 100, { start: 1, end: 3 }],
  ['bytes=100-', 100, 'unsatisfiable'],
  ['bytes=100-200', 100, 'unsatisfiable'],
  ['bytes=500-', 100, 'unsatisfiable'],
  ['bytes=-0', 100, 'unsatisfiable'],
  ['bytes=0-', 0, 'unsatisfiable'],
  ['bytes=-5', 0, 'unsatisfiable'],
  ['bytes=0-1,5-6', 100, 'whole'],
  ['bytes=9-3', 100, 'whole'],
  ['bytes=-', 100, 'whole'],
  ['bytes=a-b', 100, 'whole'],
  ['bytes=1.5-3', 100, 'whole'],
  ['items=0-9', 100, 'whole'],
  ['bytes 0-9', 100, 'whole'],
  ['bytes=4294967303-4294967402', 3 * 2 ** 30 + 2 ** 31, { start: 4_294_967_303, end: 4_294_967_403 }],
] as const)('%j of %i bytes is %j', ([header, size, expected]) => {
  expect(parseRange(header, size)).toEqual(expected)
})
