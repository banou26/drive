// The list draws only a window of its rows, so a wrong bound shows blank rows or drops the last file at any size.
import { describe, expect, test } from 'vite-plus/test'

import { windowOf } from '../../../src/ui/shared/use-virtual'

describe('windowOf', () => {
  test('the rows in view plus the overscan on each side', () => {
    expect(windowOf(4_000, 400, 40, 20_000, 8)).toEqual({ start: 92, end: 118 })
  })

  test('clamps at the top', () => {
    expect(windowOf(0, 400, 40, 20_000, 8)).toEqual({ start: 0, end: 18 })
    expect(windowOf(-50, 400, 40, 20_000, 8)).toEqual({ start: 0, end: 18 })
  })

  test('clamps at the bottom', () => {
    expect(windowOf(20_000 * 40 - 400, 400, 40, 20_000, 8)).toEqual({ start: 19_982, end: 20_000 })
  })

  test('a scroll past the end still draws the last rows', () => {
    expect(windowOf(1_000_000, 400, 40, 10, 8)).toEqual({ start: 1, end: 10 })
  })

  test('fewer rows than fit draws them all', () => {
    expect(windowOf(0, 800, 40, 5, 8)).toEqual({ start: 0, end: 5 })
  })

  test('no rows draws nothing', () => {
    expect(windowOf(0, 400, 40, 0, 8)).toEqual({ start: 0, end: 0 })
    expect(windowOf(300, 400, 40, 0, 8)).toEqual({ start: 0, end: 0 })
  })

  test('a viewport not measured yet still draws the first rows', () => {
    expect(windowOf(0, 0, 40, 100, 8)).toEqual({ start: 0, end: 9 })
  })
})
