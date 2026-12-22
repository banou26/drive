// The view is what the UI draws, so when a node or content becomes visible and how it reads must be exact.
import type { Draft, Op } from '../../src/domain/ops'
import type { BackendConfig, LibraryView, Media, StorageSettings, Thumbs } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { apply, emptyRegisters } from '../../src/domain/merge'
import { SETTINGS_ID } from '../../src/domain/ops'
import { DEFAULT_STORAGE } from '../../src/domain/types'
import { emptyView, project } from '../../src/domain/view'

const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

const stamped = (drafts: Draft[]): Op[] =>
  drafts.map((draft, index) => ({ ...draft, s: `${String(index + 1).padStart(15, '0')}0000writer01` }) as Op)

const viewOf = (drafts: Draft[]) => {
  const registers = emptyRegisters()
  return project(emptyView(), registers, apply(registers, stamped(drafts)))
}

const folder = (id: string, parent: string | null = null): Draft[] => [
  { e: 'folder', id, g: 'born', v: 10 },
  { e: 'folder', id, g: 'name', v: `name-${id}` },
  { e: 'folder', id, g: 'parent', v: parent },
]

const file = (id: string): Draft[] => [
  { e: 'file', id, g: 'born', v: 20 },
  { e: 'file', id, g: 'name', v: `name-${id}` },
  { e: 'file', id, g: 'parent', v: null },
  { e: 'file', id, g: 'body', v: { contentId: 'c1', modifiedAt: 7 } },
]

const blob: Draft = { e: 'content', id: 'c1', g: 'blob', v: { size: 3, mime: 'text/plain', key: KEY } }
const replica = (k: string, locator: string | null): Draft =>
  ({ e: 'content', id: 'c1', g: 'replica', k, v: locator ? { locator, encrypted: true, storedSize: 31 } : null })

const FOLDER = { id: 'd1', parentId: null, name: 'name-d1', createdAt: 10, starred: false, trashedAt: null, sharedAt: null }
const FILE = { id: 'f1', parentId: null, name: 'name-f1', createdAt: 20, starred: false, trashedAt: null, sharedAt: null, contentId: 'c1', modifiedAt: 7 }
const CONTENT = { id: 'c1', size: 3, mime: 'text/plain', key: KEY, replicas: [] }
const MEDIA: Media = { kind: 'image', takenAt: 1_700_000_000_000, zone: 540, width: 4_000, height: 3_000, camera: 'Fuji X100', place: [35.6, 139.7] }
const THUMBS: Thumbs = { grid: { pack: 'p1', offset: 10, length: 20 }, tint: '#a0b0c0' }

const nodeRows: { rule: string, drafts: Draft[], id: string, node: unknown }[] = [
  { rule: 'a folder exists once born, name and parent are set', drafts: folder('d1'), id: 'd1', node: FOLDER },
  { rule: 'a folder without born does not exist', drafts: folder('d1').slice(1), id: 'd1', node: undefined },
  { rule: 'a folder without name does not exist', drafts: folder('d1').filter(d => d.g !== 'name'), id: 'd1', node: undefined },
  { rule: 'a folder without parent does not exist', drafts: folder('d1').slice(0, 2), id: 'd1', node: undefined },
  { rule: 'a file also needs body', drafts: file('f1').slice(0, 3), id: 'f1', node: undefined },
  { rule: 'a file with body exists', drafts: file('f1'), id: 'f1', node: FILE },
  { rule: 'parentId is the raw register value', drafts: folder('d1', 'missing'), id: 'd1', node: { ...FOLDER, parentId: 'missing' } },
  {
    rule: 'star, trash and share read their registers',
    drafts: [...file('f1'), { e: 'file', id: 'f1', g: 'star', v: true }, { e: 'file', id: 'f1', g: 'trash', v: 99 }, { e: 'file', id: 'f1', g: 'share', v: 98 }],
    id: 'f1',
    node: { ...FILE, starred: true, trashedAt: 99, sharedAt: 98 },
  },
  {
    rule: 'a share with a copy of its own reads that beside its time',
    drafts: [...file('f1'), { e: 'file', id: 'f1', g: 'share', v: { at: 98, copy: 'c1_link_1' } }],
    id: 'f1',
    node: { ...FILE, sharedAt: 98, linkCopy: 'c1_link_1' },
  },
  {
    rule: 'a share that includes places says so beside its time',
    drafts: [...file('f1'), { e: 'file', id: 'f1', g: 'share', v: { at: 98, places: true } }],
    id: 'f1',
    node: { ...FILE, sharedAt: 98, sharedPlaces: true },
  },
  {
    rule: 'cleared trash and share read null',
    drafts: [...file('f1'), { e: 'file', id: 'f1', g: 'trash', v: 99 }, { e: 'file', id: 'f1', g: 'trash', v: null }, { e: 'file', id: 'f1', g: 'share', v: null }],
    id: 'f1',
    node: FILE,
  },
  { rule: 'dead removes the node', drafts: [...folder('d1'), { e: 'folder', id: 'd1', g: 'dead', v: true }], id: 'd1', node: undefined },
  {
    rule: 'a folder and a file sharing an id read as the folder',
    drafts: [...file('d1'), ...folder('d1')],
    id: 'd1',
    node: FOLDER,
  },
]

const contentRows: { rule: string, drafts: Draft[], content: unknown }[] = [
  { rule: 'a content exists once blob is set', drafts: [blob], content: CONTENT },
  { rule: 'a content without blob does not exist', drafts: [replica('fkn', 'a')], content: undefined },
  {
    rule: 'sha256 is carried when set',
    drafts: [{ ...blob, v: { size: 3, mime: 'text/plain', key: KEY, sha256: 'ab'.repeat(32) } } as Draft],
    content: { ...CONTENT, sha256: 'ab'.repeat(32) },
  },
  {
    rule: 'a replica carries a key of its own when it has one',
    drafts: [blob, { e: 'content', id: 'c1', g: 'replica', k: 'fkn', v: { locator: 'f', encrypted: true, storedSize: 31, key: KEY } }],
    content: { ...CONTENT, replicas: [{ backendId: 'fkn', locator: 'f', encrypted: true, storedSize: 31, key: KEY }] },
  },
  {
    rule: 'replicas are the non-null registers, fkn first, then by backend id',
    drafts: [blob, replica('zeta', 'z'), replica('alpha', 'a'), replica('fkn', 'f'), replica('gone', null)],
    content: {
      ...CONTENT,
      replicas: [
        { backendId: 'fkn', locator: 'f', encrypted: true, storedSize: 31 },
        { backendId: 'alpha', locator: 'a', encrypted: true, storedSize: 31 },
        { backendId: 'zeta', locator: 'z', encrypted: true, storedSize: 31 },
      ],
    },
  },
  { rule: 'dead removes the content', drafts: [blob, { e: 'content', id: 'c1', g: 'dead', v: true }], content: undefined },
  {
    rule: 'media and thumbs are carried when set',
    drafts: [blob, { e: 'content', id: 'c1', g: 'media', v: MEDIA }, { e: 'content', id: 'c1', g: 'thumbs', v: THUMBS }],
    content: { ...CONTENT, media: MEDIA, thumbs: THUMBS },
  },
  {
    rule: 'thumbs set to null read as none',
    drafts: [blob, { e: 'content', id: 'c1', g: 'thumbs', v: THUMBS }, { e: 'content', id: 'c1', g: 'thumbs', v: null }],
    content: CONTENT,
  },
  { rule: 'media without blob is no content', drafts: [{ e: 'content', id: 'c1', g: 'media', v: MEDIA }], content: undefined },
  {
    rule: 'omitted is absent when every omit register is unset or false',
    drafts: [blob, { e: 'content', id: 'c1', g: 'omit', k: 'fkn', v: true }, { e: 'content', id: 'c1', g: 'omit', k: 'fkn', v: false }],
    content: CONTENT,
  },
  {
    rule: 'omitted lists true keys with fkn first then lexicographically',
    drafts: [
      blob,
      { e: 'content', id: 'c1', g: 'omit', k: 'zeta', v: true },
      { e: 'content', id: 'c1', g: 'omit', k: 'alpha', v: true },
      { e: 'content', id: 'c1', g: 'omit', k: 'fkn', v: true },
      { e: 'content', id: 'c1', g: 'omit', k: 'beta', v: false },
    ],
    content: { ...CONTENT, omitted: ['fkn', 'alpha', 'zeta'] },
  },
]

const info = (name: string, createdAt = 5): Draft => ({ e: 'album', id: 'a1', g: 'info', v: { name, createdAt } })
const item = (fileId: string, at: number | null): Draft => ({ e: 'album', id: 'a1', g: 'item', k: fileId, v: at })

const albumRows: { rule: string, drafts: Draft[], album: unknown }[] = [
  { rule: 'an album exists once info is set', drafts: [info('Trip')], album: { id: 'a1', name: 'Trip', createdAt: 5, cover: null, items: new Map() } },
  { rule: 'an album without info does not exist', drafts: [item('f1', 1), { e: 'album', id: 'a1', g: 'cover', v: 'f1' }], album: undefined },
  {
    rule: 'items are the non-null item registers, and the cover reads its register',
    drafts: [info('Trip'), item('f2', 7), item('f1', 6), item('f3', 8), item('f3', null), { e: 'album', id: 'a1', g: 'cover', v: 'f2' }],
    album: { id: 'a1', name: 'Trip', createdAt: 5, cover: 'f2', items: new Map([['f1', 6], ['f2', 7]]) },
  },
  { rule: 'the last info wins', drafts: [info('Trip'), info('Holiday', 9)], album: { id: 'a1', name: 'Holiday', createdAt: 9, cover: null, items: new Map() } },
  { rule: 'dead removes the album', drafts: [info('Trip'), item('f1', 1), { e: 'album', id: 'a1', g: 'dead', v: true }], album: undefined },
]

const S3: BackendConfig = {
  kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.test', region: 'r', bucket: 'b', accessKeyId: 'a',
  secretAccessKey: 's', prefix: '', pathStyle: true, encrypted: true, mirror: false,
}
const config = (id: string, name = 'Bucket'): Draft => ({ e: 'backend', id, g: 'config', v: { ...S3, name } })
const settings = (primary: string, fknMirror = false): Draft => ({ e: 'settings', id: SETTINGS_ID, g: 'storage', v: { primary, fknMirror } })

const storageRows: { rule: string, drafts: Draft[], backends: string[], storage: StorageSettings }[] = [
  { rule: 'no settings read as FKN storage', drafts: [], backends: [], storage: DEFAULT_STORAGE },
  { rule: 'a backend exists once its config is set', drafts: [config('b1')], backends: ['b1'], storage: DEFAULT_STORAGE },
  { rule: 'a primary that names a backend is kept', drafts: [config('b1'), settings('b1', true)], backends: ['b1'], storage: { primary: 'b1', fknMirror: true } },
  { rule: 'a primary that names no backend reads as FKN', drafts: [settings('b1', true)], backends: [], storage: { primary: 'fkn', fknMirror: true } },
  { rule: 'a primary whose backend is dead reads as FKN', drafts: [config('b1'), settings('b1'), { e: 'backend', id: 'b1', g: 'dead', v: true }], backends: [], storage: DEFAULT_STORAGE },
  { rule: 'a dead backend stays dead', drafts: [{ e: 'backend', id: 'b1', g: 'dead', v: true }, config('b1')], backends: [], storage: DEFAULT_STORAGE },
]

describe('project', () => {
  test.for(storageRows)('$rule', ({ drafts, backends, storage }) => {
    const view = viewOf(drafts)
    expect([...view.backends.keys()]).toEqual(backends)
    expect(view.storage).toEqual(storage)
  })

  test('a backend reads as its config and its id, the last config winning', () => {
    expect(viewOf([config('b1'), config('b1', 'Renamed')]).backends.get('b1')).toEqual({ ...S3, name: 'Renamed', id: 'b1' })
  })

  test('the settings take a backend that arrives after them, and drop it when it dies', () => {
    const registers = emptyRegisters()
    const step = (view: LibraryView, drafts: Draft[], at: number) =>
      project(view, registers, apply(registers, drafts.map(draft => ({ ...draft, s: `${String(at).padStart(15, '0')}0000writer01` }) as Op)))
    const first = step(emptyView(), [settings('b1')], 1)
    expect(first.storage.primary).toBe('fkn')
    const second = step(first, [config('b1')], 2)
    expect(second.storage.primary).toBe('b1')
    expect(second.nodes).toBe(first.nodes)
    const third = step(second, [{ e: 'backend', id: 'b1', g: 'dead', v: true }], 3)
    expect(third.storage.primary).toBe('fkn')
    expect(third.backends.size).toBe(0)
  })


  test.for(nodeRows)('$rule', ({ drafts, id, node }) => {
    expect(viewOf(drafts).nodes.get(id)).toEqual(node)
  })

  test.for(contentRows)('$rule', ({ drafts, content }) => {
    expect(viewOf(drafts).contents.get('c1')).toEqual(content)
  })

  test.for(albumRows)('$rule', ({ drafts, album }) => {
    expect(viewOf(drafts).albums.get('a1')).toEqual(album)
  })

  test('a share exists once its info is set, reads ending as false until set, and goes when dead', () => {
    const locator = 'https://cdn.fkn.app/123e4567-e89b-42d3-a456-426614174000'
    const info = {
      kind: 'folder', target: 'd1', name: 'Trip', madeAt: 5, count: 1, manifest: { locator, key: KEY }, pack: null, exposed: [['c1', locator]],
    } as const
    const ending: Draft = { e: 'share', id: 's1', g: 'ending', v: true }
    expect(viewOf([ending]).shares.size).toBe(0)
    expect(viewOf([{ e: 'share', id: 's1', g: 'info', v: info }]).shares.get('s1')).toEqual({ id: 's1', ...info, ending: false })
    expect(viewOf([{ e: 'share', id: 's1', g: 'info', v: info }, ending]).shares.get('s1')?.ending).toBe(true)
    expect(viewOf([{ e: 'share', id: 's1', g: 'info', v: info }, { e: 'share', id: 's1', g: 'dead', v: true }]).shares.size).toBe(0)
  })

  test('an app is there while it is allowed, and its folder is known again once it is allowed again', () => {
    const allow = (v: number | null): Draft => ({ e: 'app', id: 'app1', g: 'allow', v })
    const folder: Draft = { e: 'app', id: 'app1', g: 'folder', v: 'd1' }
    expect(viewOf([allow(5)]).apps.get('app1')).toEqual({ id: 'app1', allowedAt: 5, folder: null })
    expect(viewOf([allow(5), folder]).apps.get('app1')).toEqual({ id: 'app1', allowedAt: 5, folder: 'd1' })
    expect(viewOf([allow(5), folder, allow(null)]).apps.size).toBe(0)
    expect(viewOf([folder]).apps.size).toBe(0)
    expect(viewOf([allow(5), folder, allow(null), allow(6)]).apps.get('app1')).toEqual({ id: 'app1', allowedAt: 6, folder: 'd1' })
  })

  test('an album change leaves the nodes and contents maps as they were', () => {
    const registers = emptyRegisters()
    const first = project(emptyView(), registers, apply(registers, stamped([...folder('d1'), blob])))
    const second = project(first, registers, apply(registers, [{ s: `${'9'.repeat(15)}0000writer01`, e: 'album', id: 'a1', g: 'info', v: { name: 'A', createdAt: 1 } }]))
    expect(second.rev).toBe(first.rev + 1)
    expect(second.nodes).toBe(first.nodes)
    expect(second.contents).toBe(first.contents)
    expect(second.albums.get('a1')?.name).toBe('A')
    expect(first.albums.size).toBe(0)
  })

  test('a change makes a new view and never mutates the published one', () => {
    const registers = emptyRegisters()
    const first = project(emptyView(), registers, apply(registers, stamped([...folder('d1'), blob])))
    const frozen = { nodes: new Map(first.nodes), contents: new Map(first.contents) }
    const second = project(first, registers, apply(registers, [{ s: `${'9'.repeat(15)}0000writer01`, e: 'folder', id: 'd1', g: 'name', v: 'renamed' }]))
    expect(second).not.toBe(first)
    expect(second.rev).toBe(first.rev + 1)
    expect(second.nodes).not.toBe(first.nodes)
    expect(second.contents).toBe(first.contents)
    expect(second.nodes.get('d1')?.name).toBe('renamed')
    expect(first.nodes).toEqual(frozen.nodes)
    expect(first.contents).toEqual(frozen.contents)
  })

  test('a change nobody can see answers the same view', () => {
    const registers = emptyRegisters()
    const view: LibraryView = emptyView()
    expect(project(view, registers, apply(registers, stamped([{ e: 'folder', id: 'd1', g: 'star', v: true }])))).toBe(view)
    expect(project(view, registers, [])).toBe(view)
  })
})
