// The Move dialog draws only the folders of expanded branches, so a library of thousands of folders opens quickly,
// and it must never offer a moved folder, a folder inside it, or a trashed one as a target.
import { describe, expect, test } from 'vite-plus/test'

import { pathTo, treeRows } from '../../../src/ui/files/move-tree'
import { file, folder, viewOf } from '../view'

const view = viewOf([
  folder('p', 'Photos'),
  folder('a', 'archive'),
  folder('a1', 'old', 'a'),
  folder('a2', 'Older', 'a'),
  folder('a1x', 'deep', 'a1'),
  folder('t', 'Trashed', null, { trashedAt: 1 }),
  file('f', 'note.txt', 'a1'),
])

const drawn = (rows: ReturnType<typeof treeRows>) => rows.map(row => `${'  '.repeat(row.depth)}${row.name}${row.expandable ? ' +' : ''}`)

describe('treeRows', () => {
  test('collapsed, only the root is drawn', () => {
    expect(drawn(treeRows(view, ['f'], new Set()))).toEqual(['Files +'])
  })

  test('an expanded branch shows its child folders by name, and nothing below a collapsed one', () => {
    expect(drawn(treeRows(view, ['f'], new Set([null, 'a'])))).toEqual([
      'Files +', '  archive +', '    old +', '    Older', '  Photos',
    ])
  })

  test('a moved folder and everything under it is left out, along with the trash', () => {
    expect(drawn(treeRows(view, ['a1'], new Set([null, 'a', 'a1'])))).toEqual(['Files +', '  archive +', '    Older', '  Photos'])
  })

  test('an expanded folder under a collapsed one stays hidden', () => {
    expect(drawn(treeRows(view, ['f'], new Set([null, 'a1'])))).toEqual(['Files +', '  archive +', '  Photos'])
  })
})

describe('pathTo', () => {
  test('opens the root and every folder down to the current one', () => {
    expect(pathTo(view, 'a1')).toEqual(new Set([null, 'a', 'a1']))
    expect(pathTo(view, null)).toEqual(new Set([null]))
  })
})
