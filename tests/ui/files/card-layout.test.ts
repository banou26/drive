import { expect, test } from 'vite-plus/test'

import { cardHits, cardLayout } from '../../../src/ui/files/card-layout'
import { itemAbove, rowOfItem, rowsIn } from '../../../src/ui/photos/layout'

test('folder and file rows line up, with no empty rows at group boundaries', () => {
  for (const width of [320, 390, 518, 620, 760, 1024, 1440]) {
    for (const folders of [0, 1, 3, 5, 30]) {
      const { lines, columns, height } = cardLayout(width, 30, folders, false)
      expect(columns).toBeGreaterThanOrEqual(2)
      expect(lines.reduce((count, line) => count + line.tiles.length, 0)).toBe(30)
      let previous = 0
      for (const line of lines) {
        expect(line.top).toBeGreaterThan(previous)
        expect(line.tiles.length).toBeGreaterThan(0)
        const last = line.tiles.at(-1)!
        expect(last.left + last.width).toBeLessThan(width)
        previous = line.top + line.height
      }
      expect(height).toBeGreaterThan(previous)
      if (folders < 30) expect(lines[rowOfItem(lines, folders)]?.start).toBe(folders)
    }
  }
})

test('arrows keep the nearest column when crossing a short folder row', () => {
  const { lines } = cardLayout(390, 9, 3, true)
  expect(itemAbove(lines, 4, -1)).toBe(2)
  expect(itemAbove(lines, 2, 1)).toBe(3)
  expect(itemAbove(lines, 1, 1)).toBe(2)
  expect(itemAbove(lines, 7, 1)).toBe(7)
})

test('box selection counts cards beyond the rendered window and leaves gaps empty', () => {
  const ids = Array.from({ length: 500 }, (_, index) => String(index))
  const { lines, height } = cardLayout(390, ids.length, 3, false)
  const { start, end } = rowsIn(lines, height - 800, 800, 440)
  expect(start).toBeGreaterThan(200)
  expect(end).toBe(lines.length)
  const rect = { top: 0, left: 0, right: 390, bottom: height }
  expect(cardHits(ids, lines, rect)).toEqual(ids)
  expect(cardHits(ids, lines, { ...rect, left: 194, right: 196 })).toEqual([])
  expect(cardHits(ids, lines, { ...rect, right: 100 }).slice(0, 6)).toEqual(['0', '2', '3', '5', '7', '9'])
})
