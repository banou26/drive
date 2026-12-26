// The import page shows a library before all of it is listed, so what the grid draws has to stay one consistent list
// while pages arrive: the same photo at the same index in all three parts, on the day Google Photos shows.
import type { GooglePhoto } from '../../../src/app/google-photos'

import { describe, expect, test } from 'vite-plus/test'

import { arrange } from '../../../src/ui/photos/import/arrange'

const TODAY = '2026-12-22'

const photo = (key: string, taken: string, extra: Partial<GooglePhoto> = {}): GooglePhoto => ({
  key, name: `${key}.jpg`, size: 1, takenAt: Date.parse(taken), zone: 0, width: 400, height: 300, picture: `https://pictures.example/${key}`, ...extra,
})

const shown = ({ items, groups }: ReturnType<typeof arrange>) => {
  let at = 0
  return groups.map(({ label, aspects }) => [label, items.slice(at, at += aspects.length).map(item => item.id)])
}

describe('arrange', () => {
  test('by day where each photo was taken, a photo of an earlier day that comes later joined to its day', () => {
    const arranged = arrange([
      photo('east', '2026-12-21T20:00Z', { zone: 540 }),
      photo('west', '2026-12-21T18:00Z'),
      photo('east too', '2026-12-21T16:00Z', { zone: 540 }),
      photo('old', '2024-11-23T12:00Z'),
    ], TODAY)
    expect(shown(arranged)).toEqual([['Today', ['east', 'east too']], ['Yesterday', ['west']], ['Nov 23, 2024', ['old']]])
    expect(arranged.photos.map(each => each.key)).toEqual(arranged.items.map(item => item.id))
  })

  test('as they come and with no day header in an album', () => {
    const arranged = arrange([photo('b', '2020-01-01T12:00Z'), photo('a', '2024-01-01T12:00Z')])
    expect(shown(arranged)).toEqual([[null, ['b', 'a']]])
    expect(shown(arrange([], TODAY))).toEqual([])
  })

  test('a tile knows its picture, favorite, shape and length, and none for a video of unknown length', () => {
    const { items, groups } = arrange([
      photo('a', '2024-01-01T12:00Z', { favorite: true, width: 300, height: 200 }),
      photo('b', '2024-01-01T11:00Z', { durationMs: 5_000 }),
      photo('c', '2024-01-01T10:00Z', { durationMs: 0 }),
    ], TODAY)
    expect(items.map(({ name, starred, thumb, media }) => [name, starred, thumb, media?.kind, media?.durationMs])).toEqual([
      ['a.jpg', true, 'https://pictures.example/a', 'image', undefined],
      ['b.jpg', false, 'https://pictures.example/b', 'video', 5_000],
      ['c.jpg', false, 'https://pictures.example/c', 'video', undefined],
    ])
    expect(groups[0]?.aspects[0]).toBe(1.5)
  })
})
