// A sign-in forgets every page of Google Photos, and a large library takes a minute to be listed again. What is on screen
// must not shrink meanwhile, as a selection made there would shrink with it, and must not outlive a change of account.
import { describe, expect, test } from 'vite-plus/test'

import { relisted } from '../../../src/ui/photos/import/use-pages'

const items = (...keys: string[]) => keys.map(key => ({ key }))

const after = (listed: string[], found: string[], ended = false) =>
  relisted(items(...listed), new Map(items(...found).map(item => [item.key, item])), ended).map(item => item.key)

describe('relisted', () => {
  test('a first listing grows with every page', () => {
    expect(after([], ['a'])).toEqual(['a'])
    expect(after(['a'], ['a', 'b'])).toEqual(['a', 'b'])
  })

  test('what was listed stays until all of it is listed again, also while nothing answered, and new items come with the rest', () => {
    expect(after(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c'])
    expect(after(['a', 'b', 'c'], ['new', 'a', 'b'])).toEqual(['a', 'b', 'c'])
    expect(after(['a', 'b', 'c'], ['new', 'a', 'b', 'c'])).toEqual(['new', 'a', 'b', 'c'])
  })

  test('at the end only what is there now is listed', () => {
    expect(after(['a', 'b', 'c'], ['a', 'c'], true)).toEqual(['a', 'c'])
    expect(after(['a'], [], true)).toEqual([])
  })

  test('the first page of another library takes its place at once', () => {
    expect(after(['a', 'b', 'c'], ['x'])).toEqual(['x'])
  })
})
