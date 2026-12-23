// A folder or album link hands out the keys of everything its manifest lists, so the manifest must list exactly the
// live files of that folder tree or album, and the share page decodes it from bytes it cannot trust.
import type { Content, FileNode, FolderNode, LibraryView, Share, ShareManifest } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { buildManifest, decodeManifest, encodeManifest, exposure, filesOfAlbum, filesOfFolder } from '../../src/domain/share-manifest'
import { SHARE_MAX_FILES } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const OWN_KEY = 'zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJ'
const locator = (n: number) => `https://cdn.fkn.app/00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const folder = (id: string, parentId: string | null, trashedAt: number | null = null): FolderNode =>
  ({ id, parentId, name: `name ${id}`, createdAt: 1, starred: false, trashedAt, sharedAt: null })

const file = (id: string, parentId: string | null, options: { trashedAt?: number, sharedAt?: number, contentId?: string } = {}): FileNode => ({
  ...folder(id, parentId, options.trashedAt ?? null),
  name: `${id}.jpg`,
  sharedAt: options.sharedAt ?? null,
  contentId: options.contentId ?? `c-${id}`,
  modifiedAt: 7,
})

const content = (id: string, n: number, extra: Partial<Content> = {}): Content =>
  ({ id, size: n * 10, mime: 'image/jpeg', key: KEY, replicas: [{ backendId: 'fkn', locator: locator(n), encrypted: true, storedSize: 1 }], ...extra })

const viewOf = (nodes: FileNode[] | (FileNode | FolderNode)[], contents: Content[], extra: Partial<LibraryView> = {}): LibraryView => ({
  ...emptyView(),
  nodes: new Map(nodes.map(node => [node.id, node])),
  contents: new Map(contents.map(each => [each.id, each])),
  ...extra,
})

const media = { kind: 'image', takenAt: 5, width: 4, height: 3 } as const

const library = () => viewOf([
  folder('top', null),
  file('f1', 'top'),
  folder('sub', 'top'),
  file('f2', 'sub'),
  file('f3', 'sub', { trashedAt: 9 }),
  folder('gone', 'top', 9),
  file('f4', 'gone'),
  folder('deep', 'gone'),
  file('f7', 'deep'),
  folder('sibling', null),
  file('f5', 'sibling'),
  file('f6', 'sibling'),
], [
  content('c-f1', 1, { media }),
  content('c-f2', 2, { replicas: [{ backendId: 'fkn', locator: locator(2), encrypted: true, storedSize: 1, key: OWN_KEY }] }),
  ...[3, 4, 5, 6, 7].map(n => content(`c-f${n}`, n)),
], {
  albums: new Map([['a1', { id: 'a1', name: 'Best', createdAt: 1, cover: null, items: new Map([['f1', 1], ['f3', 2], ['f6', 3], ['zz', 4]]) }]]),
})

const valid = (): ShareManifest => buildManifest(library(), {
  kind: 'folder',
  name: 'Trip',
  madeAt: 3,
  picked: filesOfFolder(library(), 'top'),
  pack: { locator: locator(90), key: KEY },
  thumbs: new Map([['c-f1', { offset: 0, length: 4, tint: '#0a0b0c' }]]),
  copies: new Map(), places: false,
})

describe('filesOfFolder and buildManifest', () => {
  test('name exactly the untrashed files of the tree, with their folders and copies, and nothing else', () => {
    const picked = filesOfFolder(library(), 'top')
    expect(picked.folders.map(each => each.id)).toEqual(['top', 'sub'])
    expect(picked.files.map(each => each.id)).toEqual(['f1', 'f2'])
    expect(valid()).toEqual({
      v: 1,
      kind: 'folder',
      name: 'Trip',
      madeAt: 3,
      folders: [{ name: 'name top', parent: -1 }, { name: 'name sub', parent: 0 }],
      files: [
        { name: 'f1.jpg', folder: 0, size: 10, modifiedAt: 7, locator: locator(1), key: KEY, media, thumb: { offset: 0, length: 4, tint: '#0a0b0c' } },
        { name: 'f2.jpg', folder: 1, size: 20, modifiedAt: 7, locator: locator(2), key: OWN_KEY },
      ],
      pack: { locator: locator(90), key: KEY },
    })
  })

  test('a folder that is missing, in the trash or under a trashed folder names nothing', () => {
    for (const id of ['nope', 'gone', 'deep', 'f1']) expect(filesOfFolder(library(), id)).toEqual({ folders: [], files: [] })
  })

  test('an album names its live items only', () => {
    const picked = filesOfAlbum(library(), 'a1')
    expect(picked.files.map(each => each.id)).toEqual(['f6', 'f1'])
    const manifest = buildManifest(library(), { kind: 'album', name: 'Best', madeAt: 1, picked, pack: null, thumbs: new Map(), copies: new Map(), places: false })
    expect(manifest.folders).toEqual([])
    expect(manifest.files.map(each => [each.name, each.folder, each.locator])).toEqual([['f6.jpg', -1, locator(6)], ['f1.jpg', -1, locator(1)]])
  })

  test('a file without an FKN copy cannot be listed', () => {
    const view = viewOf([folder('top', null), file('f1', 'top')], [{ ...content('c-f1', 1), replicas: [] }])
    expect(() => buildManifest(view, { kind: 'folder', name: 'T', madeAt: 1, picked: filesOfFolder(view, 'top'), pack: null, thumbs: new Map(), copies: new Map(), places: false })).toThrow()
  })
})

const tweak = (change: (manifest: Record<string, unknown> & ShareManifest) => void) => {
  const manifest = structuredClone(valid()) as Record<string, unknown> & ShareManifest
  change(manifest)
  return encodeManifest(manifest)
}

describe('decodeManifest', () => {
  test('round trips', () => {
    expect(decodeManifest(encodeManifest(valid()))).toEqual(valid())
    const placed = { ...valid(), places: true } as const
    expect(decodeManifest(encodeManifest(placed))).toEqual(placed)
  })

  test.for([
    ['a newer version', tweak(m => void (m.v = 2 as 1))],
    ['an unknown kind', tweak(m => void (m.kind = 'file' as 'folder'))],
    ['an extra field', tweak(m => void (m.extra = 1))],
    ['a name with a slash', tweak(m => void (m.name = 'a/b'))],
    ['a fractional madeAt', tweak(m => void (m.madeAt = 1.5))],
    ['no folders in a folder link', tweak(m => void (m.folders = []))],
    ['folders in an album link', tweak(m => {
      m.kind = 'album'
      for (const each of m.files) each.folder = -1
    })],
    ['a first folder with a parent', tweak(m => void (m.folders[0]!.parent = 0))],
    ['a folder parent out of range', tweak(m => void (m.folders[1]!.parent = 5))],
    ['a folder that is its own parent', tweak(m => void (m.folders[1]!.parent = 1))],
    ['a cycle between two folders', tweak(m => void m.folders.push({ name: 'x', parent: 3 }, { name: 'y', parent: 2 }))],
    ['a negative folder parent past the first', tweak(m => void (m.folders[1]!.parent = -1))],
    ['a folder name that is empty', tweak(m => void (m.folders[1]!.name = ''))],
    ['more folders than a link may hold', tweak(m => {
      for (let index = 0; index <= SHARE_MAX_FILES; index++) m.folders.push({ name: 'more', parent: 0 })
    })],
    ['a file folder out of range', tweak(m => void (m.files[1]!.folder = 2))],
    ['a file folder of -1 in a folder link', tweak(m => void (m.files[1]!.folder = -1))],
    ['a file name with a control character', tweak(m => void (m.files[0]!.name = 'a\u0007b'))],
    ['a negative size', tweak(m => void (m.files[0]!.size = -1))],
    ['a modifiedAt that is text', tweak(m => void (m.files[0]!.modifiedAt = '7' as unknown as number))],
    ['a locator on another host', tweak(m => void (m.files[0]!.locator = 'https://cdn.example.com/00000000-0000-4000-8000-000000000001'))],
    ['a locator over http', tweak(m => void (m.files[0]!.locator = locator(1).replace('https', 'http')))],
    ['a locator with an upper case uuid', tweak(m => void (m.files[0]!.locator = `https://cdn.fkn.app/${'ABCDEF00-0000-4000-8000-000000000001'}`))],
    ['a locator with a path after it', tweak(m => void (m.files[0]!.locator = `${locator(1)}/x`))],
    ['a short key', tweak(m => void (m.files[0]!.key = 'short'))],
    ['media of an unknown kind', tweak(m => void (m.files[0]!.media = { ...media, kind: 'audio' as 'image' }))],
    ['a thumb without its tint', tweak(m => void (m.files[0]!.thumb = { offset: 0, length: 4 } as never))],
    ['a thumb when there is no pack', tweak(m => void (m.pack = null))],
    ['a pack on another host', tweak(m => void (m.pack = { locator: 'https://other.example/x', key: KEY }))],
    ['a file with an extra field', tweak(m => void Object.assign(m.files[0]!, { contentId: 'c-f1' }))],
    ['places that are off', tweak(m => void Object.assign(m, { places: false }))],
    ['too many files', tweak(m => void (m.files = Array.from({ length: SHARE_MAX_FILES + 1 }, () => m.files[1]!)))],
  ] as const)('rejects %s', ([, bytes]) => {
    expect(decodeManifest(bytes)).toBe(null)
  })

  test('rejects bytes that are not UTF-8 JSON', () => {
    expect(decodeManifest(new Uint8Array([0xff, 0xfe]))).toBe(null)
    expect(decodeManifest(new TextEncoder().encode('{'))).toBe(null)
    expect(decodeManifest(new TextEncoder().encode('null'))).toBe(null)
  })

  test('accepts exactly SHARE_MAX_FILES files', () => {
    expect(decodeManifest(tweak(m => void (m.files = Array.from({ length: SHARE_MAX_FILES }, () => m.files[1]!))))).not.toBe(null)
  })
})

const share = (id: string, exposed: [string, string][], ending = false): Share => ({
  id, kind: 'folder', target: 'top', name: 'T', madeAt: 1, count: exposed.length, manifest: { locator: locator(99), key: KEY }, pack: null, exposed, ending,
})

describe('exposure', () => {
  test('names shared files, live shares whose copy is current, and neither ending shares, replaced copies nor the original of a copy that a link has of its own', () => {
    const view = viewOf([
      file('fa', null, { sharedAt: 1 }),
      file('fb', null, { contentId: 'c-fa', sharedAt: 2 }),
      { ...file('own', null, { contentId: 'c-fc', sharedAt: 3 }), linkCopy: 'c-fc_link_1' },
      file('fc', null),
    ], ['c-fa', 'c-fc', 'c-fd', 'c-fe'].map((id, index) => content(id, index + 1)), {
      shares: new Map([
        ['s1', share('s1', [['c-fa', locator(1)], ['c-fc', locator(2)], ['c-fd', locator(50)]])],
        ['s2', share('s2', [['c-fe', locator(4)], ['c-fc', locator(2)]], true)],
        ['s3', share('s3', [['gone', locator(1)]])],
      ]),
    })
    expect(new Map([...exposure(view)].map(([id, by]) => [id, [...by].sort()]))).toEqual(new Map([
      ['c-fa', ['fa', 'fb', 's1']],
      ['c-fc', ['s1']],
      ['c-fc_link_1', ['own']],
    ]))
  })
})
