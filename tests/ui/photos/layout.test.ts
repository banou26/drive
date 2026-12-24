// The timeline grid is drawn from this layout alone, so a row that misses the width, a tile out of order or a row
// lost from the window shows straight away in the library.
import type { Group, Row, TileRow } from '../../../src/ui/photos/layout'

import { describe, expect, test } from 'vite-plus/test'

import { aspectOf, GAP, HEADER, itemAbove, layout, monthAt, rowOfItem, rowsIn, stops, targetHeight } from '../../../src/ui/photos/layout'
import { timed } from '../../timed'

const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
  return seed / 2_147_483_648
}

const groupsOf = (sizes: readonly number[], seed = 7, labels = true): Group[] => {
  const next = random(seed)
  return sizes.map((size, index) => {
    const day = new Date(Date.UTC(2024, 11, 31) - index * 86_400_000).toISOString().slice(0, 10)
    return { day, label: labels ? day : null, aspects: Array.from({ length: size }, () => 0.5 + next() * 2) }
  })
}

const tileRows = (rows: readonly Row[]) => rows.filter((row): row is TileRow => 'tiles' in row)

const lastRows = (rows: readonly Row[]) => {
  const last = new Set<TileRow>()
  rows.forEach((row, index) => {
    const next = rows[index + 1]
    if ('tiles' in row && (!next || !('tiles' in next))) last.add(row)
  })
  return last
}

const rightEdge = (row: TileRow) => {
  const tile = row.tiles.at(-1)
  return tile ? tile.left + tile.width : 0
}

describe('aspectOf', () => {
  test.for([
    ['a landscape photo', { kind: 'image', width: 4000, height: 3000 }, 4 / 3],
    ['a panorama, clamped', { kind: 'image', width: 9000, height: 1000 }, 2.5],
    ['a tall strip, clamped', { kind: 'image', width: 100, height: 1000 }, 0.5],
    ['an image of unknown size', { kind: 'image', width: 0, height: 0 }, 4 / 3],
    ['a video of unknown size', { kind: 'video', width: 0, height: 0 }, 16 / 9],
    ['a video of known size', { kind: 'video', width: 1080, height: 1920 }, 0.5625],
  ] as const)('%s', ([, media, expected]) => {
    expect(aspectOf(media)).toBeCloseTo(expected, 9)
  })

  test('nothing known reads as an image', () => {
    expect(aspectOf(undefined)).toBeCloseTo(4 / 3, 9)
  })
})

describe('targetHeight', () => {
  test.for([[1280, 220], [720, 220], [719, 120], [350, 120]] as const)('at %i px it is %i', ([width, expected]) => {
    expect(targetHeight(width)).toBe(expected)
  })
})

describe.for([1280, 720, 350, 200] as const)('layout at %i px', width => {
  const groups = groupsOf([1, 2, 7, 25, 3, 60, 12])
  const { rows, height, count } = layout(groups, width)
  const target = targetHeight(width)
  const last = lastRows(rows)

  test('every row but the last of a day spans the width within 1 px, never taller than 1.5 times the target', () => {
    for (const row of tileRows(rows)) {
      if (last.has(row)) continue
      expect(Math.abs(rightEdge(row) - width)).toBeLessThan(1)
      expect(row.height).toBeLessThanOrEqual(target * 1.5 + 1e-9)
    }
  })

  test('the last row of a day is never stretched: at the target height from the left, or full and shorter', () => {
    for (const row of last) {
      expect(row.tiles[0]?.left).toBe(0)
      expect(row.height).toBeLessThanOrEqual(target)
      if (row.height < target) expect(Math.abs(rightEdge(row) - width)).toBeLessThan(1)
      else expect(rightEdge(row)).toBeLessThanOrEqual(width)
    }
    expect([...last].some(row => row.height === target && rightEdge(row) < width - 1)).toBe(true)
  })

  test('items keep their order, each once, with the gap between neighbours', () => {
    const seen: number[] = []
    for (const row of tileRows(rows)) {
      row.tiles.forEach((tile, offset) => {
        seen.push(row.start + offset)
        const before = row.tiles[offset - 1]
        if (before) expect(tile.left - (before.left + before.width)).toBeCloseTo(GAP, 6)
      })
    }
    expect(seen).toEqual(Array.from({ length: count }, (_, index) => index))
    expect(count).toBe(110)
  })

  test('a header leads each day, and rows follow each other down to the total height', () => {
    const headers = rows.filter(row => !('tiles' in row))
    expect(headers.map(row => row.day)).toEqual(groups.map(group => group.day))
    for (const header of headers) expect(header.height).toBe(HEADER)
    rows.forEach((row, index) => {
      const next = rows[index + 1]
      if (next) expect(next.top).toBeGreaterThanOrEqual(row.top + row.height)
    })
    const end = rows.at(-1)
    expect(height).toBe(end ? end.top + end.height : 0)
  })
})

describe('layout', () => {
  test('a tile is as wide as its aspect at the row height', () => {
    const { rows } = layout([{ day: '2024-01-01', label: null, aspects: [2, 1, 0.5] }], 1280)
    const [row] = tileRows(rows)
    expect(row?.height).toBe(220)
    expect(row?.tiles.map(tile => tile.width)).toEqual([440, 220, 110])
  })

  test('a group without a label has no header', () => {
    const { rows } = layout(groupsOf([5], 1, false), 1280)
    expect(rows.every(row => 'tiles' in row)).toBe(true)
  })

  test('no width lays out nothing', () => {
    expect(layout(groupsOf([5]), 0)).toMatchObject({ rows: [], height: 0, count: 5 })
  })

  test('50,000 items lay out quickly, every row below the one before', async () => {
    const groups = groupsOf(Array.from({ length: 1_000 }, (_, index) => 50 + (index % 7)), 3)
    const count = groups.reduce((sum, group) => sum + group.aspects.length, 0)
    expect(count).toBeGreaterThanOrEqual(50_000)
    const { answer: { rows }, ms } = await timed(() => layout(groups, 1280))
    expect(ms).toBeLessThan(1_000)
    for (let index = 1; index < rows.length; index++) expect((rows[index] as Row).top).toBeGreaterThan((rows[index - 1] as Row).top)
  })
})

describe('rowsIn', () => {
  const { rows, height } = layout(groupsOf(Array.from({ length: 40 }, () => 15)), 1280)
  const visible = (top: number, viewport: number, overscan: number) =>
    rows.flatMap((row, index) => (row.top + row.height > top - overscan && row.top < top + viewport + overscan ? [index] : []))

  test.for([
    ['the top', 0],
    ['the middle', 0.5],
    ['the bottom', 1],
  ] as const)('at %s it answers exactly the rows in view and overscan', ([, at]) => {
    const top = Math.max(0, (height - 800) * at)
    const { start, end } = rowsIn(rows, top, 800, 300)
    const expected = visible(top, 800, 300)
    expect(Array.from({ length: end - start }, (_, index) => start + index)).toEqual(expected)
    expect(expected.length).toBeGreaterThan(0)
  })

  test('past the end there is nothing', () => {
    expect(rowsIn(rows, height + 10_000, 800, 300)).toEqual({ start: rows.length, end: rows.length })
  })
})

describe('stops and monthAt', () => {
  const sizes = Array.from({ length: 400 }, (_, index) => 1 + (index % 9))
  const { rows } = layout(groupsOf(sizes), 1280)

  test('one stop per month, newest first, rising from 0 and below 1', () => {
    const found = stops(rows)
    expect(found.map(stop => stop.month)).toEqual([...new Set(rows.map(row => row.day.slice(0, 7)))])
    expect(found[0]?.at).toBe(0)
    for (let index = 1; index < found.length; index++) expect(found[index]?.at).toBeGreaterThan(found[index - 1]?.at ?? 1)
    expect(found.at(-1)?.at).toBeLessThan(1)
  })

  test('the month at a stop is that stop\'s month', () => {
    for (const stop of stops(rows)) expect(monthAt(rows, stop.at)).toBe(stop.month)
  })

  test('the ends and past them', () => {
    expect(monthAt(rows, 0)).toBe('2024-12')
    expect(monthAt(rows, 1)).toBe(rows.at(-1)?.day.slice(0, 7))
    expect(monthAt(rows, 7)).toBe(rows.at(-1)?.day.slice(0, 7))
    expect(monthAt([], 0.5)).toBe('')
  })
})

describe('moving between rows', () => {
  const { rows } = layout([{ day: '2024-01-02', label: 'a', aspects: [1, 1, 1, 1, 1, 1, 1] }, { day: '2024-01-01', label: 'b', aspects: [3] }], 720)

  test('rowOfItem finds the tile row of every item', () => {
    for (let index = 0; index < 8; index++) {
      const row = rows[rowOfItem(rows, index)] as TileRow
      expect(index - row.start).toBeGreaterThanOrEqual(0)
      expect(index - row.start).toBeLessThan(row.tiles.length)
    }
  })

  test('down and up land on the nearest tile of the next tile row, across a header, and stay at the ends', () => {
    expect(itemAbove(rows, 0, 1)).toBe(3)
    expect(itemAbove(rows, 3, -1)).toBe(0)
    expect(itemAbove(rows, 6, 1)).toBe(7)
    expect(itemAbove(rows, 7, 1)).toBe(7)
    expect(itemAbove(rows, 1, -1)).toBe(1)
  })
})
