// A folder link lists one folder at a time from its manifest: its folders first, then its files, in the sort asked,
// and an album link groups its files by the day each was taken.
import { describe, expect, test } from 'vite-plus/test'

import { albumDays, entriesOf, trailOf } from '../../../src/ui/share-page/listing'
import { album, linked, trip } from './manifest'

const names = (folder: number, key: 'name' | 'date' | 'size', dir: 'asc' | 'desc') =>
  entriesOf(trip(), folder, { key, dir }).map(entry => entry.name)

describe('entriesOf', () => {
  test('the children of a folder, folders first, each by name', () => {
    expect(entriesOf(trip(), 0, { key: 'name', dir: 'asc' })).toEqual([
      { folder: 2, name: 'Day 1' },
      { folder: 1, name: 'Day 2' },
      { file: 3, name: 'Agenda.txt', modifiedAt: 7, size: 20 },
      { file: 0, name: 'notes.txt', modifiedAt: 3, size: 30 },
    ])
    expect(names(2, 'name', 'asc')).toEqual(['Morning', 'a.png', 'b.png'])
    expect(names(3, 'name', 'asc')).toEqual(['dawn.png'])
    expect(names(1, 'name', 'asc')).toEqual([])
  })

  test('folders stay first in every sort', () => {
    expect(names(0, 'name', 'desc')).toEqual(['Day 2', 'Day 1', 'notes.txt', 'Agenda.txt'])
    expect(names(0, 'date', 'desc')).toEqual(['Day 2', 'Day 1', 'Agenda.txt', 'notes.txt'])
    expect(names(2, 'size', 'asc')).toEqual(['Morning', 'b.png', 'a.png'])
  })
})

test('trailOf runs from the shared folder down to the open one', () => {
  expect(trailOf(trip(), 3)).toEqual([0, 2, 3])
  expect(trailOf(trip(), 0)).toEqual([0])
})

test('albumDays groups by the day taken where it was taken, and a file with no media by its modified day', () => {
  const at = (day: string, hour: number) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
  const photos = album([
    linked('a.jpg', -1, { media: { kind: 'image', takenAt: at('2024-08-01', 20), zone: 540, width: 4, height: 3 } }),
    linked('b.jpg', -1, { media: { kind: 'image', takenAt: at('2024-08-02', 3), width: 4, height: 3 } }),
    linked('notes.txt', -1, { modifiedAt: at('2024-08-02', 12) }),
    linked('c.jpg', -1, { media: { kind: 'image', takenAt: at('2025-03-10', 12), width: 4, height: 3 } }),
  ])
  expect(albumDays(photos, 0)).toEqual([
    { day: '2024-08-02', files: [0, 1, 2] },
    { day: '2025-03-10', files: [3] },
  ])
})
