// Every command is one commit other devices replay, so a command that would break the tree is refused before it commits.
import { describe, expect, test } from 'vite-plus/test'

import { createActions, validName } from '../../src/app/actions'
import { isTrashed, parentOf } from '../../src/domain/tree'
import { FKN_BACKEND } from '../../src/domain/types'
import { file, folder, world } from '../library/helpers'

const setup = async () => {
  const shared = world()
  const library = shared.open(shared.device().files)
  await library.sync()
  await library.commit([...folder('a', 'A'), ...folder('b', 'B', 'a'), ...folder('c', 'C'), ...file('f', 'f.txt', 'b')])
  const actions = createActions(library, { now: () => 5_000 })
  return { ...shared, library, actions, node: (id: string) => library.view().nodes.get(id) }
}

describe('validName', () => {
  test.for([
    ['report.pdf', 'report.pdf'],
    ['  padded  ', 'padded'],
    ['x'.repeat(255), 'x'.repeat(255)],
    ['x'.repeat(256), null],
    ['', null],
    ['   ', null],
    ['a/b', null],
    ['tab\there', null],
    ['line\nbreak', null],
    ['del\u007f', null],
    ['c1\u0085', null],
    ['日本語', '日本語'],
    ['a\\b', 'a\\b'],
  ] as const)('%j is %j', ([name, expected]) => {
    expect(validName(name)).toBe(expected)
  })
})

describe('actions', () => {
  test('createFolder makes a folder and rejects a bad name or a gone parent', async () => {
    const { actions, node } = await setup()
    const id = await actions.createFolder('a', '  New  ')
    expect(node(id)).toMatchObject({ name: 'New', parentId: 'a', createdAt: 5_000 })
    await expect(actions.createFolder('a', 'x/y')).rejects.toThrow()
    await expect(actions.createFolder('f', 'Inside a file')).rejects.toThrow()
    await expect(actions.createFolder('missing', 'Lost')).rejects.toThrow()
  })

  test('rename trims and refuses an invalid name', async () => {
    const { actions, node } = await setup()
    await actions.rename('f', ' g.txt ')
    expect(node('f')?.name).toBe('g.txt')
    await expect(actions.rename('f', '')).rejects.toThrow()
    expect(node('f')?.name).toBe('g.txt')
  })

  test('move refuses its own subtree and anything but a live folder', async () => {
    const { actions, node, library } = await setup()
    await expect(actions.move(['a'], 'a')).rejects.toThrow()
    await expect(actions.move(['a'], 'b')).rejects.toThrow()
    await expect(actions.move(['c', 'a'], 'b')).rejects.toThrow()
    await expect(actions.move(['c'], 'f')).rejects.toThrow()
    await actions.trash(['c'])
    await expect(actions.move(['f'], 'c')).rejects.toThrow()
    await actions.move(['b'], null)
    expect(node('b')?.parentId).toBe(null)
    await actions.move(['f'], 'a')
    expect(parentOf(library.view(), 'f')).toBe('a')
  })

  test('star and trash each commit once for all their nodes', async () => {
    const { actions, node, library } = await setup()
    const commits: number[] = []
    const commit = library.commit
    library.commit = drafts => {
      commits.push(drafts.length)
      return commit(drafts)
    }
    await actions.star(['a', 'f'], true)
    await actions.trash(['a', 'c'])
    expect(commits).toEqual([2, 2])
    expect(node('a')).toMatchObject({ starred: true, trashedAt: 5_000 })
    expect(node('f')?.starred).toBe(true)
  })

  test('restore clears trash and moves a node under a trashed folder to the root', async () => {
    const { actions, node } = await setup()
    await actions.trash(['f'])
    await actions.trash(['a'])
    await actions.restore(['f'])
    expect(node('f')).toMatchObject({ trashedAt: null, parentId: null })
    await actions.restore(['a'])
    expect(node('a')).toMatchObject({ trashedAt: null, parentId: null })
    expect(node('b')?.parentId).toBe('a')
  })

  test('a node restored together with its trashed folder stays in it', async () => {
    const { actions, node, library } = await setup()
    await actions.trash(['f'])
    await actions.trash(['a'])
    await actions.restore(['a', 'f'])
    expect(node('f')).toMatchObject({ trashedAt: null, parentId: 'b' })
    expect(node('a')).toMatchObject({ trashedAt: null, parentId: null })
    expect(isTrashed(library.view(), 'f')).toBe(false)
  })

  test('share marks a file once, and refuses a folder or a file with no FKN copy', async () => {
    const { actions, node, library } = await setup()
    await expect(actions.share('f')).rejects.toThrow('This file cannot be shared.')
    await library.commit([{ e: 'content', id: 'c-f', g: 'replica', k: FKN_BACKEND, v: { locator: 'https://cdn.fkn.app/x', encrypted: true, storedSize: 31 } }])
    await expect(actions.share('a')).rejects.toThrow('Only a file can be shared.')
    await expect(actions.share('missing')).rejects.toThrow('Only a file can be shared.')
    expect(node('f')?.sharedAt).toBe(null)
    const commits: number[] = []
    const commit = library.commit
    library.commit = drafts => {
      commits.push(drafts.length)
      return commit(drafts)
    }
    await actions.share('f')
    expect(node('f')?.sharedAt).toBe(5_000)
    await actions.share('f')
    expect(node('f')?.sharedAt).toBe(5_000)
    expect(commits).toEqual([1])
  })
})
