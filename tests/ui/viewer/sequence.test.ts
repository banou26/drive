// The viewer steps through the list it was opened from, so a wrong order, a folder in the sequence or a lost place
// after a trash would send Previous and Next somewhere the person did not expect.
import { describe, expect, test } from 'vite-plus/test'

import { afterRemoval, sequenceOf, stepFrom } from '../../../src/ui/viewer/sequence'
import { file, folder, viewOf } from '../view'

const view = viewOf([
  folder('d', 'Docs'),
  file('c', 'c.txt'),
  file('a', 'a.txt'),
  file('b', 'b.txt'),
  file('t', 'trashed.txt', null, { trashedAt: 1 }),
  file('x', 'x.txt', 'd'),
  file('w', 'w.txt', 'd'),
])

describe('sequenceOf', () => {
  test('keeps the order the opener handed over', () => {
    expect(sequenceOf(view, 'b', ['c', 'b', 'a'])).toEqual(['c', 'b', 'a'])
  })

  test('drops what is no longer a live file from the opener list', () => {
    expect(sequenceOf(view, 'b', ['c', 't', 'd', 'b', 'gone'])).toEqual(['c', 'b'])
  })

  test('a link with no list falls back to the files of the folder holding it, by name, never its folders', () => {
    expect(sequenceOf(view, 'b', [])).toEqual(['a', 'b', 'c'])
    expect(sequenceOf(view, 'x', [])).toEqual(['w', 'x'])
  })

  test('an opener list without the file falls back to its folder', () => {
    expect(sequenceOf(view, 'x', ['a', 'b'])).toEqual(['w', 'x'])
  })
})

describe('stepFrom', () => {
  const ids = ['a', 'b', 'c']

  test('moves one either way inside the list', () => {
    expect(stepFrom(ids, 'b', 1)).toBe('c')
    expect(stepFrom(ids, 'b', -1)).toBe('a')
  })

  test('stops at both ends', () => {
    expect(stepFrom(ids, 'c', 1)).toBeNull()
    expect(stepFrom(ids, 'a', -1)).toBeNull()
  })

  test('answers nothing for a file outside the list', () => {
    expect(stepFrom(ids, 'z', 1)).toBeNull()
  })
})

describe('afterRemoval', () => {
  test('shows the next file, the previous one at the end, and nothing once none is left', () => {
    expect(afterRemoval(['a', 'b', 'c'], 'b')).toBe('c')
    expect(afterRemoval(['a', 'b', 'c'], 'c')).toBe('b')
    expect(afterRemoval(['a'], 'a')).toBeNull()
  })
})
