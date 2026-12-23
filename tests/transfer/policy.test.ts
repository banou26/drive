// The reconciler, uploads and reads all act on these answers, so each one is pinned as a table over hand-built views.
import type { Health } from '../../src/backends/open'
import type { BackendEntry, Content, FileNode, FolderNode, LibraryView, Replica, StorageSettings } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { createFknBackend } from '../../src/backends/fkn'
import { createHealth } from '../../src/backends/open'
import { DEFAULT_STORAGE } from '../../src/domain/types'
import { emptyView } from '../../src/domain/view'
import { heldCopies, isNamed, isTaken, leavingContents, liveContents, misplacedCopies, missingCopies, passedContents, placeOf, readOrder, targetsOf } from '../../src/transfer/policy'
import { createMemoryStore } from '../fake/raw'

const folder = (id: string, name: string, parentId: string | null = null, trashedAt: number | null = null): FolderNode =>
  ({ id, parentId, name, createdAt: 1, starred: false, trashedAt, sharedAt: null })

const file = (id: string, name: string, contentId: string, parentId: string | null = null, trashedAt: number | null = null): FileNode =>
  ({ ...folder(id, name, parentId, trashedAt), contentId, modifiedAt: 1 })

const replica = (backendId: string, locator = `${backendId}-object`, encrypted = true): Replica =>
  ({ backendId, locator, encrypted, storedSize: 3 })

const content = (id: string, ...replicas: Replica[]): Content => ({ id, size: 3, mime: 'text/plain', key: 'k', replicas })

const entry = (id: string, options: { mirror?: boolean, encrypted?: boolean } = {}): BackendEntry =>
  ({ id, kind: 'webdav', name: id, url: 'https://dav.example.test/', auth: null, encrypted: options.encrypted ?? true, mirror: options.mirror ?? false })

const viewOf = (parts: {
  nodes?: ReadonlyArray<FileNode | FolderNode>
  contents?: readonly Content[]
  backends?: readonly BackendEntry[]
  storage?: Partial<StorageSettings>
}): LibraryView => ({
  ...emptyView(),
  nodes: new Map((parts.nodes ?? []).map(node => [node.id, node])),
  contents: new Map((parts.contents ?? []).map(each => [each.id, each])),
  backends: new Map((parts.backends ?? []).map(each => [each.id, each])),
  storage: { ...DEFAULT_STORAGE, ...parts.storage },
})

describe('targetsOf', () => {
  test.for([
    ['FKN alone by default', viewOf({}), ['fkn']],
    ['an added primary alone', viewOf({ backends: [entry('b1')], storage: { primary: 'b1' } }), ['b1']],
    ['an added primary and the FKN mirror', viewOf({ backends: [entry('b1')], storage: { primary: 'b1', fknMirror: true } }), ['b1', 'fkn']],
    ['mirrors by id after the primary', viewOf({ backends: [entry('b2', { mirror: true }), entry('b1', { mirror: true })] }), ['fkn', 'b1', 'b2']],
    ['a primary that also mirrors, once', viewOf({ backends: [entry('b1', { mirror: true })], storage: { primary: 'b1' } }), ['b1']],
    ['FKN as primary and mirror, once', viewOf({ storage: { fknMirror: true } }), ['fkn']],
    ['a primary that no longer exists reads as FKN', viewOf({ backends: [entry('b1', { mirror: true })], storage: { primary: 'gone', fknMirror: true } }), ['fkn', 'b1']],
  ] as const)('%s', ([, view, targets]) => {
    expect(targetsOf(view)).toEqual(targets)
  })
})

describe('passedContents', () => {
  const passed = (replicas: string[], omitted: string[], parts: Partial<Parameters<typeof viewOf>[0]> = {}, shared: number | null = null) => {
    const view = viewOf({
      backends: [entry('b1'), entry('b2', { mirror: true })],
      storage: { primary: 'b1' },
      nodes: [{ ...file('f1', 'a.txt', 'c1'), sharedAt: shared }],
      contents: [{ ...content('c1', ...replicas.map(id => replica(id))), omitted }],
      ...parts,
    })
    return [...passedContents(view)].flatMap(([id, contents]) => contents.map(each => `${each}:${id}`))
  }

  test.for<[string, string[], string[]]>([
    ['the FKN copy goes once every storage has one', passed(['fkn', 'b1', 'b2'], ['passing-fkn']), ['c1:fkn']],
    ['it stays while one of them has none', passed(['fkn', 'b1'], ['passing-fkn']), []],
    ['a storage the file is kept off does not count', passed(['fkn', 'b1'], ['b2', 'passing-fkn']), ['c1:fkn']],
    ['one that no app saved stays, also when it is switched off there', passed(['fkn', 'b1', 'b2'], ['fkn']), []],
    ['it stays while a link opens it', passed(['fkn', 'b1', 'b2'], ['passing-fkn'], {}, 5), []],
    ['it stays once the settings want one on FKN', passed(['fkn', 'b1', 'b2'], ['passing-fkn'], { storage: { primary: 'b1', fknMirror: true } }), []],
    ['nothing goes when there is none any more', passed(['b1', 'b2'], ['passing-fkn']), []],
    ['nothing goes when the file is kept off every other storage', passed(['fkn', 'b1'], ['b1', 'b2', 'passing-fkn']), []],
    ['a file in the trash is left as it is', passed(['fkn', 'b1', 'b2'], ['passing-fkn'], { nodes: [file('f1', 'a.txt', 'c1', null, 5)] }), []],
    ['the copy that a person moved the file into Drive from goes too', passed(['b3', 'b1', 'b2'], ['passing-b3']), ['c1:b3']],
    ['that one stays while a storage has none', passed(['b3', 'b1'], ['passing-b3']), []],
    ['a link does not keep it', passed(['fkn', 'b3', 'b1', 'b2'], ['passing-b3'], {}, 5), ['c1:b3']],
    ['it stays once the settings want one there', passed(['b1', 'b2'], ['passing-b2']), []],
  ])('%s', ([, found, wanted]) => {
    expect(found).toEqual(wanted)
  })
})

const tree = [
  folder('d1', 'Docs'),
  folder('d2', 'Old', 'd1'),
  folder('t1', 'Trashed', null, 5),
  file('f1aaaaaaaaaa', 'a.txt', 'c1'),
  file('f9', 'b.txt', 'c1'),
  file('f2bbbbbbbbbb', 'deep.txt', 'c2', 'd2'),
  file('f3', 'gone.txt', 'c3', null, 5),
  file('f4', 'inside.txt', 'c4', 't1'),
  file('f5', 'later.txt', 'c4'),
  file('f6', 'only-trash.txt', 'c5', 't1'),
]

const treeView = viewOf({ nodes: tree, contents: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map(id => content(id, replica('fkn'))) })

describe('placeOf', () => {
  test.for([
    ['the smallest id of two files decides', 'c1', { path: 'a.txt' }],
    ['the effective ancestors give the path', 'c2', { path: 'Docs/Old/deep.txt' }],
    ['a trashed file gives none', 'c3', null],
    ['a file in a trashed folder is passed over for an untrashed one', 'c4', { path: 'later.txt' }],
    ['a content only under a trashed folder has none', 'c5', null],
    ['a content no file references has none', 'c6', null],
  ] as const)('%s', ([, id, place]) => {
    expect(placeOf(treeView, id)).toEqual(place)
  })
})

describe('liveContents', () => {
  test('only contents an untrashed file references', () => {
    expect(liveContents(treeView).map(each => each.id).sort()).toEqual(['c1', 'c2', 'c4'])
  })
})

describe('missingCopies', () => {
  const nodes = [file('f1', 'a.txt', 'c1'), file('f2', 'b.txt', 'c2'), file('f3', 'c.txt', 'c3', null, 5)]
  test.for([
    ['nothing while every copy is on FKN', {}, []],
    ['each live content without a copy on a new mirror', { backends: [entry('m', { mirror: true })] }, ['c1:m']],
    ['FKN mirror with an added primary', { backends: [entry('p')], storage: { primary: 'p', fknMirror: true } }, ['c1:p', 'c2:p']],
    ['a primary that no longer exists wants FKN only', { storage: { primary: 'gone' } }, []],
  ] as const)('%s', ([, settings, missing]) => {
    const view = viewOf({
      nodes,
      contents: [content('c1', replica('fkn')), content('c2', replica('fkn'), replica('m')), content('c3', replica('fkn'))],
      ...settings,
    })
    expect(missingCopies(view).map(each => `${each.content.id}:${each.target}`)).toEqual(missing)
  })
})

describe('a file whose copies were all taken off', () => {
  /** The file `f1` on the storages of `on`, not wanted on those of `omitted`, and a copy taken off it on each of `off`. */
  const parts = (on: string[], omitted: string[], off: string[], more: Partial<Parameters<typeof viewOf>[0]> = {}) => {
    const taken = off.map(id => ({ ...content(`left-${id}`, replica(id)), omitted: ['leaving'] }))
    const view = viewOf({
      nodes: [file('f1', 'a.txt', 'c1')],
      contents: [{ ...content('c1', ...on.map(id => replica(id))), omitted }, ...taken, { ...content('other', replica('fkn', 'other')), key: 'k2', omitted: ['leaving'] }],
      backends: [entry('b1', { mirror: true }), entry('b2')],
      ...more,
    })
    return {
      held: (heldCopies(view).get('k') ?? []).map(({ backendId }) => backendId),
      leaving: [...leavingContents(view)],
      missing: missingCopies(view).map(({ content: { id }, target }) => `${id}:${target}`),
    }
  }

  test.for<[string, ReturnType<typeof parts>, ReturnType<typeof parts>]>([
    ['it has a copy that stays: the others go', parts(['b1'], ['fkn'], ['fkn', 'b2']), { held: [], leaving: ['left-fkn', 'left-b2', 'other'], missing: [] }],
    ['it has none: they are held, and it gets one on the default storage', parts([], ['fkn', 'b1'], ['fkn', 'b1']), { held: ['fkn', 'b1'], leaving: ['other'], missing: ['c1:fkn'] }],
    ['it gets one where it is still wanted instead', parts([], ['fkn'], ['fkn', 'b1']), { held: ['fkn', 'b1'], leaving: ['other'], missing: ['c1:b1'] }],
    ['a copy it is not wanted at does not count, and is taken for the one that stays', parts(['b1'], ['fkn', 'b1'], ['fkn']), { held: ['fkn'], leaving: ['other'], missing: ['c1:b1'] }],
    ['nor does one on storage that is gone', parts(['gone'], ['fkn', 'b1'], ['fkn']), { held: ['fkn'], leaving: ['other'], missing: ['c1:fkn'] }],
    ['one in the trash gets none, but keeps what it has', parts([], ['fkn', 'b1'], ['fkn'], { nodes: [file('f1', 'a.txt', 'c1', null, 5)] }), { held: ['fkn'], leaving: ['other'], missing: [] }],
    ['once it is deleted for good they go', parts([], ['fkn', 'b1'], ['fkn'], { nodes: [] }), { held: [], leaving: ['left-fkn', 'other'], missing: [] }],
  ])('%s', ([, found, wanted]) => {
    expect(found).toEqual(wanted)
  })
})

describe('misplacedCopies', () => {
  const readable = entry('r', { encrypted: false })
  const backends = new Map([
    ['fkn', createFknBackend({} as never)],
    ['r', createExternalBackend(readable, createMemoryStore().store)],
    ['e', createExternalBackend(entry('e'), createMemoryStore().store)],
  ])
  const nodes = [folder('d', 'Docs'), file('f1aaaaaaaa', 'a.txt', 'c1', 'd'), file('f2', 'b.txt', 'c2'), file('f3', 'c.txt', 'c3', null, 5)]
  test.for([
    ['a copy at the plain path is in place', replica('r', 'Docs/a.txt', false), []],
    ['a copy beside it is in place', replica('r', 'Docs/a (0123abcd).txt', false), []],
    ['a copy whose path differs only in case is in place', replica('r', 'docs/A.txt', false), []],
    ['a copy at an old path is misplaced', replica('r', 'a.txt', false), ['c1:r:Docs/a.txt']],
    ['an encrypted copy has no place', replica('e', 'objects/x'), []],
    ['an FKN copy has no place', replica('fkn'), []],
    ['a copy that a person moved the file into Drive from stays where it is until it goes', replica('r', 'a.txt', false), [], ['passing-r']],
  ] as const)('%s', ([, copy, misplaced, omitted = []]) => {
    const view = viewOf({ nodes, backends: [readable, entry('e')], contents: [{ ...content('c1', copy), omitted }, content('c3', replica('r', 'old.txt', false))] })
    expect(misplacedCopies(view, backends).map(each => `${each.content.id}:${each.replica.backendId}:${each.place.path}`)).toEqual(misplaced)
  })
})

describe('isNamed and isTaken', () => {
  const view = viewOf({
    nodes: [file('f1', 'A.txt', 'c1')],
    contents: [content('c1', replica('r', 'Docs/A.txt', false)), { ...content('c2', replica('r', 'Docs/b.txt', false)), key: 'k'.repeat(43), omitted: ['leaving'] }],
  })
  test.for([
    ['the place of a copy that stays', 'r', 'Docs/A.txt', true, true],
    ['the same in another case, which some storage takes for one', 'r', 'docs/a.TXT', true, true],
    ['the place of a copy that is leaving', 'r', 'Docs/B.txt', true, false],
    ['the same path on another storage', 'e', 'Docs/A.txt', false, false],
    ['any other path', 'r', 'Docs/c.txt', false, false],
  ] as const)('%s', ([, backendId, locator, named, taken]) => {
    const copy = replica(backendId, locator, false)
    expect([isNamed(view, copy), isTaken(view, copy)]).toEqual([named, taken])
  })
})

describe('readOrder', () => {
  const mixed = content('c', replica('r0', 'a.txt', false), replica('fkn'), replica('b1'))
  const failing = (...ids: string[]): Health => ({ mark: () => {}, failing: id => ids.includes(id) })
  test.for([
    ['FKN and encrypted copies before readable ones', [], ['fkn', 'b1', 'r0']],
    ['a failing FKN after the other encrypted copy', ['fkn'], ['b1', 'fkn', 'r0']],
    ['a failing encrypted copy still before a readable one', ['b1'], ['fkn', 'b1', 'r0']],
    ['a failing readable copy last', ['r0'], ['fkn', 'b1', 'r0']],
    ['all failing keeps the groups', ['fkn', 'b1', 'r0'], ['fkn', 'b1', 'r0']],
  ] as const)('%s', ([, ids, order]) => {
    expect(readOrder(mixed, failing(...ids)).map(each => each.backendId)).toEqual(order)
  })

  test('a mark lasts 60 s', () => {
    let now = 1_000
    const health = createHealth(() => now)
    health.mark('fkn')
    now += 59_999
    expect(health.failing('fkn')).toBe(true)
    now += 1
    expect(health.failing('fkn')).toBe(false)
  })
})
