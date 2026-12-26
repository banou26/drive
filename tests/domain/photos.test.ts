// The photos screens draw from these projections alone, so what is in the timeline, on which day, and in an album must be exact.
import type { Album, Content, LibraryView, Media, Node } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { albumCover, albumItems, dayKey, groupByDay, isPack, packsInUse, photoInDrive, searchPhotos, timeline } from '../../src/domain/photos'
import { PACK_MIME } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'
import { file, folder } from '../ui/view'

const DAY = 86_400_000
const AT = Date.UTC(2024, 4, 6, 12)

const media = (takenAt: number, extra: Partial<Media> = {}): Media => ({ kind: 'image', takenAt, width: 4, height: 3, ...extra })

const content = (id: string, extra: Partial<Content> = {}): Content =>
  ({ id, size: 1, mime: 'image/jpeg', key: 'k', replicas: [], ...extra })

const viewOf = (nodes: Node[], contents: Content[], albums: Album[] = []): LibraryView => ({
  ...emptyView(),
  rev: 1,
  nodes: new Map(nodes.map(node => [node.id, node])),
  contents: new Map(contents.map(each => [each.id, each])),
  albums: new Map(albums.map(album => [album.id, album])),
})

const ids = (items: readonly { node: { id: string } }[]) => items.map(item => item.node.id)

describe('isPack', () => {
  test.for([
    ['a pack', PACK_MIME, true],
    ['a photo', 'image/jpeg', false],
    ['a file with no type', 'application/octet-stream', false],
  ] as const)('%s', ([, mime, expected]) => {
    expect(isPack(content('c', { mime }))).toBe(expected)
  })
})

describe('timeline', () => {
  const library = viewOf(
    [
      folder('photos', 'Photos'),
      file('new', 'new.jpg', 'photos'),
      file('old', 'old.jpg', 'photos'),
      file('tie-b', 'b.jpg', 'photos', { contentId: 'c-tie' }),
      file('tie-a', 'a.jpg', 'photos', { contentId: 'c-tie' }),
      file('same-b', 'same-b.jpg', 'photos'),
      file('same-a', 'same-a.jpg', 'photos'),
      file('text', 'notes.txt', 'photos'),
      file('binned', 'binned.jpg', 'photos', { trashedAt: 5 }),
      folder('box', 'Box', 'photos', { trashedAt: 5 }),
      file('inside', 'inside.jpg', 'box'),
      file('orphan', 'orphan.jpg', 'photos'),
    ],
    [
      content('c-new', { media: media(AT + DAY) }),
      content('c-old', { media: media(AT - DAY) }),
      content('c-tie', { media: media(AT) }),
      content('c-same-a', { media: media(AT - 1) }),
      content('c-same-b', { media: media(AT - 1) }),
      content('c-text', { mime: 'text/plain' }),
      content('c-binned', { media: media(AT) }),
      content('c-inside', { media: media(AT) }),
    ],
  )

  test('every untrashed file with media, newest first, ties by node id, the same bytes as two files once', () => {
    expect(ids(timeline(library))).toEqual(['new', 'tie-a', 'same-a', 'same-b', 'old'])
  })

  test('each item carries its content and media', () => {
    const [first] = timeline(library)
    expect(first?.content.id).toBe('c-new')
    expect(first?.media.takenAt).toBe(AT + DAY)
  })

  test('the same view answers the same list', () => {
    expect(timeline(library)).toBe(timeline(library))
  })

  test('only untrashed files inside a root Photos folder (any case) enter the timeline', () => {
    const scoped = viewOf(
      [
        folder('root-photos', 'Photos'),
        folder('sub-photos', '2025', 'root-photos'),
        folder('lower-photos', 'photos'),
        folder('upper-photos', 'PHOTOS'),
        folder('docs', 'Docs'),
        folder('nested-work', 'Work'),
        folder('nested-photos', 'Photos', 'nested-work'),
        folder('orphaned-photos', 'Photos', 'missing-parent'),
        folder('trashed-photos', 'Photos', null, { trashedAt: 5 }),
        file('root-pic', 'root-pic.jpg'),
        file('photos-file', 'photos'),
        file('docs-pic', 'docs-pic.jpg', 'docs'),
        file('nested-work-pic', 'nested.jpg', 'nested-photos'),
        file('orphaned-pic', 'orphaned.jpg', 'orphaned-photos'),
        file('trashed-folder-pic', 'trashed-folder.jpg', 'trashed-photos'),
        file('in-photos', 'in-photos.jpg', 'root-photos'),
        file('in-sub', 'in-sub.jpg', 'sub-photos'),
        file('in-lower', 'in-lower.jpg', 'lower-photos'),
        file('in-upper', 'in-upper.jpg', 'upper-photos'),
        file('dup-a-outside', 'dup.jpg', 'docs', { contentId: 'c-dup' }),
        file('dup-b-inside', 'dup.jpg', 'root-photos', { contentId: 'c-dup' }),
      ],
      [
        content('c-root-pic', { media: media(AT + 10) }),
        content('c-photos-file', { media: media(AT + 9) }),
        content('c-docs-pic', { media: media(AT + 8) }),
        content('c-nested-work-pic', { media: media(AT + 7) }),
        content('c-orphaned-pic', { media: media(AT + 6.5) }),
        content('c-trashed-folder-pic', { media: media(AT + 6) }),
        content('c-in-photos', { media: media(AT + 5) }),
        content('c-in-sub', { media: media(AT + 4) }),
        content('c-in-lower', { media: media(AT + 3) }),
        content('c-in-upper', { media: media(AT + 2) }),
        content('c-dup', { media: media(AT + 1) }),
      ],
    )
    expect(ids(timeline(scoped))).toEqual(['in-photos', 'in-sub', 'in-lower', 'in-upper', 'dup-b-inside'])
  })
})

describe('photoInDrive', () => {
  const library = viewOf(
    [
      folder('photos', 'photos'),
      folder('trip', 'Trip', 'photos'),
      folder('box', 'Box', 'photos', { trashedAt: 5 }),
      folder('docs', 'Docs'),
      folder('inner', 'Photos', 'docs'),
      file('top', 'top.jpg', 'photos'),
      file('deep', 'deep.jpg', 'trip'),
      file('binned', 'binned.jpg', 'photos', { trashedAt: 5 }),
      file('boxed', 'boxed.jpg', 'box'),
      file('root', 'root.jpg'),
      file('elsewhere', 'elsewhere.jpg', 'docs'),
      file('nested', 'nested.jpg', 'inner'),
      file('empty', 'empty.jpg', 'photos'),
      file('a-binned', 'twice.jpg', 'photos', { trashedAt: 5 }),
      file('b-live', 'twice.jpg', 'trip'),
      file('c-live', 'again.jpg', 'trip'),
      file('d-binned', 'again.jpg', 'photos', { trashedAt: 5 }),
      file('f-same', 'same.jpg', 'photos'),
      file('e-same', 'same.jpg', 'trip'),
    ],
    ['top', 'deep', 'binned', 'boxed', 'root', 'elsewhere', 'nested', 'a-binned', 'b-live', 'c-live', 'd-binned', 'e-same', 'f-same']
      .map(id => content(`c-${id}`, { size: 7 })),
  )

  test.for([
    ['straight in Photos, whatever the case of its name', 'top.jpg', 7, 'top'],
    ['at any depth under it', 'deep.jpg', 7, 'deep'],
    ['in the trash', 'binned.jpg', 7, 'binned'],
    ['in a folder in the trash', 'boxed.jpg', 7, 'boxed'],
    ['of another size', 'top.jpg', 8, null],
    ['of another name', 'Top.jpg', 7, null],
    ['at the root', 'root.jpg', 7, null],
    ['in another folder', 'elsewhere.jpg', 7, null],
    ['in a Photos folder that is not at the root', 'nested.jpg', 7, null],
    ['whose content is not there', 'empty.jpg', 1, null],
    ['untrashed, over an older one in the trash', 'twice.jpg', 7, 'b-live'],
    ['untrashed, over a newer one in the trash', 'again.jpg', 7, 'c-live'],
    ['twice, the smaller id', 'same.jpg', 7, 'e-same'],
  ] as const)('a file %s', ([, name, size, expected]) => {
    expect(photoInDrive(library, name, size)).toBe(expected)
  })

  test('the files are gone through once per view', () => {
    let walks = 0
    const nodes = new Map(library.nodes)
    const values = nodes.values.bind(nodes)
    nodes.values = () => {
      walks++
      return values()
    }
    const view = { ...library, nodes }
    expect([photoInDrive(view, 'top.jpg', 7), photoInDrive(view, 'deep.jpg', 7), photoInDrive(view, 'none.jpg', 7)]).toEqual(['top', 'deep', null])
    expect(walks).toBe(1)
    expect(photoInDrive({ ...view }, 'top.jpg', 7)).toBe('top')
    expect(walks).toBe(2)
  })
})

describe('dayKey', () => {
  const lateUtc = Date.UTC(2024, 4, 6, 22, 30)
  test.for([
    ['the capture zone when the file says', media(lateUtc, { zone: 540 }), 0, '2024-05-07'],
    ['the capture zone over the device zone', media(lateUtc, { zone: 0 }), 540, '2024-05-06'],
    ['the device zone when the file says nothing', media(lateUtc), 540, '2024-05-07'],
    ['UTC when neither moves it', media(lateUtc), 0, '2024-05-06'],
    ['a zone west of UTC', media(Date.UTC(2024, 4, 6, 3), { zone: -300 }), 0, '2024-05-05'],
    ['midnight exactly in the zone', media(Date.UTC(2024, 4, 6, 15), { zone: 540 }), 0, '2024-05-07'],
    ['a minute before it', media(Date.UTC(2024, 4, 6, 14, 59), { zone: 540 }), 0, '2024-05-06'],
  ] as const)('%s', ([, value, zone, expected]) => {
    expect(dayKey(value, zone)).toBe(expected)
  })
})

describe('groupByDay', () => {
  test('across zones each falls on the day where it was taken, and a day keeps its first place', () => {
    const library = viewOf(
      [folder('photos', 'Photos'), file('honolulu', 'honolulu.jpg', 'photos'), file('tokyo', 'tokyo.jpg', 'photos'), file('london', 'london.jpg', 'photos')],
      [
        content('c-honolulu', { media: media(Date.UTC(2024, 4, 6, 16, 30), { zone: -600 }) }),
        content('c-tokyo', { media: media(Date.UTC(2024, 4, 6, 16), { zone: 540 }) }),
        content('c-london', { media: media(Date.UTC(2024, 4, 6, 15), { zone: 60 }) }),
      ],
    )
    expect(groupByDay(timeline(library), 0).map(day => [day.day, ids(day.items)])).toEqual([
      ['2024-05-06', ['honolulu', 'london']],
      ['2024-05-07', ['tokyo']],
    ])
  })

  test('a photo with no zone follows the device zone', () => {
    const library = viewOf([folder('photos', 'Photos'), file('a', 'a.jpg', 'photos')], [content('c-a', { media: media(Date.UTC(2024, 4, 6, 23)) })])
    expect(groupByDay(timeline(library), 0).map(day => day.day)).toEqual(['2024-05-06'])
    expect(groupByDay(timeline(library), 60).map(day => day.day)).toEqual(['2024-05-07'])
  })
})

describe('albums', () => {
  const album = (cover: string | null, items: string[]): Album =>
    ({ id: 'a1', name: 'Trip', createdAt: 1, cover, items: new Map(items.map((id, index) => [id, index])) })
  const nodes = [
    file('late', 'late.jpg'),
    file('early', 'early.jpg'),
    file('tie-b', 'tie-b.jpg', null, { contentId: 'c-tie' }),
    file('tie-a', 'tie-a.jpg', null, { contentId: 'c-tie' }),
    file('plain', 'plain.txt', null, { createdAt: AT - 2 * DAY }),
    file('binned', 'binned.jpg', null, { trashedAt: 3 }),
    folder('box', 'Box', null, { trashedAt: 3 }),
    file('inside', 'inside.jpg', 'box'),
    folder('dir', 'Dir'),
  ]
  const contents = [
    content('c-late', { media: media(AT + DAY) }),
    content('c-early', { media: media(AT - DAY) }),
    content('c-tie', { media: media(AT) }),
    content('c-plain', { mime: 'text/plain' }),
    content('c-binned', { media: media(AT) }),
    content('c-inside', { media: media(AT) }),
  ]
  const every = ['late', 'early', 'tie-b', 'tie-a', 'plain', 'binned', 'inside', 'gone', 'dir']

  test('the live untrashed files, by takenAt then id, a file without media by createdAt', () => {
    const library = viewOf(nodes, contents, [album(null, every)])
    expect(albumItems(library, 'a1').map(node => node.id)).toEqual(['plain', 'early', 'tie-a', 'tie-b', 'late'])
  })

  test('a missing album has no items', () => {
    expect(albumItems(viewOf(nodes, contents), 'a1')).toEqual([])
  })

  test.for([
    ['the chosen cover while it is an item', 'late', every, 'late'],
    ['the first item when the cover is trashed', 'binned', every, 'plain'],
    ['the first item when the cover is gone', 'gone', every, 'plain'],
    ['the first item when the cover is no longer in the album', 'late', ['early', 'tie-a'], 'early'],
    ['the first item with no cover', null, every, 'plain'],
    ['nothing for an album with no live item', 'binned', ['binned', 'gone'], null],
  ] as const)('the cover: %s', ([, cover, items, expected]) => {
    const value = album(cover, [...items])
    expect(albumCover(viewOf(nodes, contents, [value]), value)?.id ?? null).toBe(expected)
  })
})

describe('searchPhotos', () => {
  const library = viewOf(
    [folder('photos', 'Photos'), file('beach', 'Beach Day.JPG', 'photos'), file('city', 'city.jpg', 'photos'), file('night', 'night.png', 'photos')],
    [
      content('c-beach', { media: media(Date.UTC(2023, 7, 14, 10), { zone: 0, camera: 'FUJIFILM X100V' }) }),
      content('c-city', { media: media(Date.UTC(2024, 4, 6, 10), { zone: 0, camera: 'Apple iPhone 15' }) }),
      content('c-night', { media: media(Date.UTC(2024, 4, 31, 23, 30)) }),
    ],
  )
  const items = timeline(library)

  test.for([
    ['an empty query keeps all', '', ['night', 'city', 'beach']],
    ['spaces alone keep all', '   ', ['night', 'city', 'beach']],
    ['a name, in any case', 'beach', ['beach']],
    ['part of a name', 'IT', ['city']],
    ['a camera, in any case', 'iphone', ['city']],
    ['part of a camera', 'fuji', ['beach']],
    ['a year', '2024', ['night', 'city']],
    ['a month of a year', '2023-08', ['beach']],
    ['a day', '2024-05-06', ['city']],
    ['a day nothing was taken on', '2024-05-07', []],
    ['a month name', 'august', ['beach']],
    ['a short month name', 'MAY', ['night', 'city']],
    ['every token must match', 'may iphone', ['city']],
    ['a token nothing matches', 'may canon', []],
    ['a day in the device zone for a photo with no zone', '2024-06-01', []],
  ] as const)('%s', ([, query, expected]) => {
    expect(ids(searchPhotos(items, query, 0))).toEqual(expected)
  })

  test('the device zone moves the day of a photo with no zone', () => {
    expect(ids(searchPhotos(items, '2024-06-01', 60))).toEqual(['night'])
    expect(ids(searchPhotos(items, 'june', 60))).toEqual(['night'])
  })
})

describe('packsInUse', () => {
  const thumbs = (pack: string, frames: string[] = []) => ({
    grid: { pack, offset: 0, length: 1 },
    tint: '#000000',
    ...(frames.length > 0 ? { seek: { every: 1_000, frames: frames.map(each => ({ pack: each, offset: 0, length: 1 })) } } : {}),
  })

  test('the packs named by the thumbs of a content some file references, trashed or not', () => {
    const library = viewOf(
      [file('live', 'a.jpg'), file('binned', 'b.jpg', null, { trashedAt: 1 }), file('video', 'c.mp4')],
      [
        content('c-live', { thumbs: thumbs('p1') }),
        content('c-binned', { thumbs: thumbs('p2') }),
        content('c-video', { thumbs: thumbs('p1', ['p3', 'p4']) }),
        content('c-orphan', { thumbs: thumbs('p5') }),
        content('p1', { mime: PACK_MIME }),
      ],
    )
    expect([...packsInUse(library)].sort()).toEqual(['p1', 'p2', 'p3', 'p4'])
  })
})
