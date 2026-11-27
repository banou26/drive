// Where a visitor is in a folder or album link lives in `history.state`, never in the address the host sees, so a
// reload and Back keep it; anything there that is not exactly a place in range reads as the shared folder.
import { describe, expect, test } from 'vite-plus/test'

import { placeOf, ROOT, stateOf } from '../../../src/ui/share-page/place'
import { album, linked, trip } from './manifest'

describe('placeOf', () => {
  test('reads the open folder and the open file', () => {
    expect(placeOf({ in: 2, item: 1 }, trip())).toEqual({ folder: 2, item: 1 })
    expect(placeOf({ in: 2, item: null }, trip())).toEqual({ folder: 2, item: null })
    expect(placeOf({ in: 0, item: null }, trip())).toEqual(ROOT)
  })

  test.for([
    ['nothing', null],
    ['undefined', undefined],
    ['a string', '?in=2'],
    ['an array', [2, 1]],
    ['a folder out of range', { in: 4, item: null }],
    ['a negative folder', { in: -1, item: null }],
    ['a fraction', { in: 1.5, item: null }],
    ['a folder as text', { in: '2', item: null }],
    ['no item', { in: 2 }],
    ['an extra key', { in: 2, item: null, at: 1 }],
    ['a file out of range', { in: 0, item: 5 }],
    ['a file as text', { in: 0, item: '0' }],
    ['a file of another folder', { in: 2, item: 0 }],
  ] as const)('%s reads as the shared folder', ([, state]) => {
    expect(placeOf(state, trip())).toEqual(ROOT)
  })

  test('an album has one folder, and any of its files may be open', () => {
    const photos = album([linked('a.jpg', -1), linked('b.jpg', -1)])
    expect(placeOf({ in: 0, item: 1 }, photos)).toEqual({ folder: 0, item: 1 })
    expect(placeOf({ in: 1, item: 1 }, photos)).toEqual(ROOT)
    expect(placeOf({ in: 0, item: 2 }, photos)).toEqual(ROOT)
  })
})

test('what stateOf writes reads back as the same place', () => {
  const manifest = trip()
  for (const place of [{ folder: 2, item: 2 }, { folder: 3, item: 4 }, { folder: 0, item: 3 }, { folder: 1, item: null }]) {
    expect(placeOf(structuredClone(stateOf(place)), manifest)).toEqual(place)
  }
})
