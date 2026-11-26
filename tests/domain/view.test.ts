// The view is what the UI draws, so when a node or content becomes visible and how it reads must be exact.
import type { Draft, Op } from '../../src/domain/ops'
import type { LibraryView } from '../../src/domain/types'

import { describe, expect, test } from 'vite-plus/test'

import { apply, emptyRegisters } from '../../src/domain/merge'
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
]

describe('project', () => {
  test.for(nodeRows)('$rule', ({ drafts, id, node }) => {
    expect(viewOf(drafts).nodes.get(id)).toEqual(node)
  })

  test.for(contentRows)('$rule', ({ drafts, content }) => {
    expect(viewOf(drafts).contents.get('c1')).toEqual(content)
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
