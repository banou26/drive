// The info panel says when a photo was taken as the place it was taken saw it, and leaves out what is unknown.
import type { Album, Content, Media, Node } from '../../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { emptyView } from '../../../src/domain/view'
import { factRows, infoRows } from '../../../src/ui/viewer/info'
import { linked } from '../share-page/manifest'
import { file, folder } from '../view'

const TAKEN = Date.UTC(2024, 10, 23, 5, 5)
const OPTIONS = { locale: 'en-US', timeZone: 'America/New_York' }

const media = (extra: Partial<Media> = {}): Media => ({ kind: 'image', takenAt: TAKEN, width: 4000, height: 3000, ...extra })

const content = (extra: Partial<Content> = {}): Content =>
  ({ id: 'c-photo', size: 3_100_000, mime: 'image/jpeg', key: 'k', replicas: [], ...extra })

const album = (id: string, name: string, items: string[]): Album =>
  ({ id, name, createdAt: 0, cover: null, items: new Map(items.map(item => [item, 1])) })

const viewOf = (nodes: Node[], albums: Album[] = []) =>
  ({ ...emptyView(), nodes: new Map(nodes.map(node => [node.id, node])), albums: new Map(albums.map(each => [each.id, each])) })

const photo = file('photo', 'IMG_0412.jpg', 'trip', { modifiedAt: Date.UTC(2025, 0, 2, 3, 4) })
const trip = folder('trip', 'Trip')

describe('infoRows', () => {
  test('a photo that says everything', () => {
    const rows = infoRows(
      photo,
      content({ media: media({ zone: 540, camera: 'Pixel 8', place: [35.681_236, 139.767_125] }) }),
      viewOf([trip, photo], [album('b', 'Tokyo', ['photo']), album('a', 'Best of', ['photo']), album('c', 'Other', ['else'])]),
      OPTIONS,
    )
    expect(rows).toEqual([
      { key: 'date', text: 'Sat, Nov 23, 2024, 14:05' },
      { key: 'name', text: 'IMG_0412.jpg' },
      { key: 'size', text: '3.1 MB · 4000 × 3000' },
      { key: 'camera', text: 'Pixel 8' },
      { key: 'place', text: '35.6812, 139.7671' },
      { key: 'folder', links: [{ text: 'Show in folder', href: '/files/trip' }] },
      { key: 'albums', links: [{ text: 'Best of', href: '/albums/a' }, { text: 'Tokyo', href: '/albums/b' }] },
    ])
  })

  test('a capture with no zone is shown in this device\'s zone', () => {
    const [date] = infoRows(photo, content({ media: media() }), viewOf([trip, photo]), OPTIONS)
    expect(date).toEqual({ key: 'date', text: 'Sat, Nov 23, 2024, 00:05' })
  })

  test('a file with no media shows its modified date, and leaves out what it has nothing for', () => {
    const notes = file('notes', 'notes.txt', null, { modifiedAt: Date.UTC(2025, 0, 2, 3, 4) })
    expect(infoRows(notes, content({ size: 12, mime: 'text/plain' }), viewOf([notes]), OPTIONS)).toEqual([
      { key: 'date', text: 'Wed, Jan 1, 2025, 22:04' },
      { key: 'name', text: 'notes.txt' },
      { key: 'size', text: '12 B' },
      { key: 'folder', links: [{ text: 'Show in folder', href: '/files' }] },
    ])
  })

  test('a video of unknown size has no dimensions', () => {
    const rows = infoRows(photo, content({ media: media({ kind: 'video', width: 0, height: 0 }) }), viewOf([trip, photo]), OPTIONS)
    expect(rows.find(row => row.key === 'size')).toEqual({ key: 'size', text: '3.1 MB' })
  })
})

test('a file a link lists has its own rows and nothing of the library', () => {
  const entry = linked('IMG_0412.jpg', -1, { size: 3_100_000, media: media({ zone: 540, camera: 'Pixel 8', place: [35.681_236, 139.767_125] }) })
  expect(factRows(entry, OPTIONS)).toEqual([
    { key: 'date', text: 'Sat, Nov 23, 2024, 14:05' },
    { key: 'name', text: 'IMG_0412.jpg' },
    { key: 'size', text: '3.1 MB · 4000 × 3000' },
    { key: 'camera', text: 'Pixel 8' },
    { key: 'place', text: '35.6812, 139.7671' },
  ])
  expect(factRows(linked('notes.txt', 0, { size: 12, modifiedAt: Date.UTC(2025, 0, 2, 3, 4) }), OPTIONS)).toEqual([
    { key: 'date', text: 'Wed, Jan 1, 2025, 22:04' },
    { key: 'name', text: 'notes.txt' },
    { key: 'size', text: '12 B' },
  ])
})
