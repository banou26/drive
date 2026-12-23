// A file keeps the name it was uploaded with, so a link has to be able to carry any name without refusing the folder.
import { describe, expect, test } from 'vite-plus/test'

import { copyName, safeName, validName } from '../../src/domain/name'

test.for([
  ['a.txt', [], 'a (copy).txt'],
  ['a.txt', ['a (copy).txt', 'a (copy 2).txt'], 'a (copy 3).txt'],
  ['a (copy).txt', [], 'a (copy) (copy).txt'],
  ['README', [], 'README (copy)'],
  ['.env', [], '.env (copy)'],
  ['a.tar.gz', [], 'a.tar (copy).gz'],
  [`${'x'.repeat(250)}.txt`, [], `${'x'.repeat(200)} (copy).txt`],
] as const)('a copy of %s beside %s', ([name, taken, expected]) => {
  const copy = copyName(name, each => (taken as readonly string[]).includes(each))
  expect([copy, validName(copy)]).toEqual([expected, expected])
})

describe('safeName', () => {
  test.for([
    ['report.pdf', 'report.pdf'],
    ['  padded  ', 'padded'],
    ['a/b\\c', 'a_b\\c'],
    ['tab\there\nnow', 'tab_here_now'],
    ['', 'file'],
    ['   ', 'file'],
    ['x'.repeat(300), 'x'.repeat(255)],
    // Half of a character that takes two is no text any more: `encodeURIComponent` throws at it.
    ['\u{1F3AC}'.repeat(128), '\u{1F3AC}'.repeat(127)],
    ['cut\uD83C.mkv', 'cut\uFFFD.mkv'],
    ['日本語', '日本語'],
  ] as const)('%s', ([name, expected]) => {
    expect(safeName(name)).toBe(expected)
  })

  test('always answers a name a link accepts', () => {
    for (const name of ['', '/', '\u0000', 'a'.repeat(1_000), ' \t ', 'ok.txt', `${'y'.repeat(254)} z`]) {
      const safe = safeName(name)
      expect(validName(safe)).toBe(safe)
    }
  })
})
