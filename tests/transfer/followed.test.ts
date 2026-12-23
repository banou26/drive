// A person changes a file on storage they added, and a scan finds it with another size: which files of Drive go on with it.
import type { BackendEntry, Content, LibraryView, Replica } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { changedId, firstOf } from '../../src/domain/share-manifest'
import { followed } from '../../src/transfer/plan'
import { file, viewOf } from '../ui/view'

const NAS: BackendEntry = { id: 'nas', kind: 'webdav', name: 'Nas', url: 'https://dav.example.com/', auth: null, encrypted: false, mirror: false }
const SITE: BackendEntry = { id: 'nas', kind: 'site', name: 'Site', provider: 'memory', jar: 'persistent', folder: 'FKN Drive', encrypted: false, mirror: false }

const copy = (over: Partial<Replica> = {}): Replica => ({ backendId: 'nas', locator: 'a.txt', encrypted: false, storedSize: 3, ...over })

const withContent = (content: Partial<Content>): LibraryView => {
  const view = viewOf([file('one', 'a.txt'), file('two', 'b.txt', null, { contentId: 'c-one' })])
  return { ...view, contents: new Map([['c-one', { id: 'c-one', size: 3, mime: 'text/plain', key: 'k', replicas: [copy()], ...content }]]) }
}

const found = (path = 'a.txt', size = 8) => [{ path, size, modified: 5 }, { path: 'other.txt', size: 1, modified: 1 }]

test.for<[string, Partial<Content>, BackendEntry, ReturnType<typeof found>, boolean]>([
  ['one that is nowhere else', {}, NAS, found(), true],
  ['one in the folder of Drive at a service', {}, SITE, found('FKN Drive/a.txt'), true],
  ['one that a person has elsewhere at a service', { replicas: [copy({ locator: '/a.txt' })] }, SITE, found(), true],
  ['one of the same size', {}, NAS, found('a.txt', 3), false],
  ['one that is not there', {}, NAS, found('b.txt'), false],
  ['one with another copy after it', { replicas: [copy(), copy({ backendId: 'box' })] }, NAS, found(), false],
  ['one with another copy before it', { replicas: [copy({ backendId: 'box' }), copy()] }, NAS, found(), false],
  ['one on other storage', { replicas: [copy({ backendId: 'box' })] }, NAS, found(), false],
  ['one that Drive has sealed', { replicas: [copy({ encrypted: true })] }, NAS, found(), false],
  ['one in a folder on a device', {}, { ...NAS, kind: 'local' } as unknown as BackendEntry, found(), false],
])('%s', ([, content, entry, files, isFollowed]) => {
  const view = withContent(content)
  expect(followed(view, view, entry, files).length > 0).toBe(isFollowed)
  expect(followed(view, viewOf([]), entry, files)).toEqual([])
})

test('every file of the content goes on with a new one, which has what was said of the old one', () => {
  const view = withContent({ omitted: ['fkn', 'passing-nas', 'gone-abc', 'leaving'] })
  const drafts = followed(view, view, NAS, found())
  const id = drafts[0]!.id
  expect([id === 'c-one', firstOf(id), firstOf(`${id}_link_12345678`)]).toEqual([false, 'c-one', 'c-one'])
  expect(changedId(id, 'f0123456')).toBe('c-one_v_f0123456')
  expect(drafts).toEqual([
    { e: 'content', id, g: 'blob', v: { size: 8, mime: 'text/plain', key: expect.stringMatching(/^[\w-]{43}$/) } },
    { e: 'content', id, g: 'replica', k: 'nas', v: { locator: 'a.txt', encrypted: false, storedSize: 8 } },
    { e: 'content', id, g: 'omit', k: 'fkn', v: true },
    { e: 'content', id, g: 'omit', k: 'passing-nas', v: true },
    { e: 'file', id: 'one', g: 'body', v: { contentId: id, modifiedAt: 5 } },
    { e: 'file', id: 'two', g: 'body', v: { contentId: id, modifiedAt: 5 } },
    { e: 'content', id: 'c-one', g: 'omit', k: 'leaving', v: true },
  ])
})
