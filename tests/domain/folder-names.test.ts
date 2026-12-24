import { describe, expect, test, vi } from 'vite-plus/test'

import { conflictName, dirsOf, diskName, isIn, isLeftAlone, numbered } from '../../src/domain/folder-names'

const bytesOf = (text: string) => new TextEncoder().encode(text).length

describe('the name that a disk gets', () => {
  test.for([
    ['plan.txt', 'plan.txt'],
    ['Été à Paris (2).jpg', 'Été à Paris (2).jpg'],
    ['日本の写真.jpg', '日本の写真.jpg'],
    ['a/b\\c:d*e?f"g<h>i|j.txt', 'a_b_c_d_e_f_g_h_i_j.txt'],
    ['tab\tand\u202Eorder.txt', 'tab_and_order.txt'],
    ['  room .txt . ', 'room .txt'],
    ['~draft~', '_draft_'],
    ['a~b', 'a~b'],
    ['CON', '_CON'],
    ['con.txt', '_con.txt'],
    ['lpt1.tar.gz', '_lpt1.tar.gz'],
    ['com10.txt', 'com10.txt'],
    ['console.log', 'console.log'],
    ['...', 'unnamed'],
    ['', 'unnamed'],
    ['half \uD83D.txt', 'half \uFFFD.txt'],
  ])('for %j is %j', ([name, expected]) => {
    expect(diskName(name!)).toBe(expected)
    expect(diskName(expected!), 'the same again').toBe(expected)
  })

  test('is cut before its extension where it is too long, and never within a character', () => {
    for (const char of ['a', 'é', '字', '🙂']) {
      const name = diskName(`${char.repeat(300)}.jpeg`)
      expect(name).toMatch(new RegExp(`^(?:${char})+\\.jpeg$`, 'u'))
      expect(bytesOf(name)).toBeLessThanOrEqual(240)
      expect(bytesOf(name)).toBeGreaterThan(235)
    }
    expect(bytesOf(numbered(`${'a'.repeat(300)}.jpeg`, () => false))).toBe(240)
  })

  test('is not counted in bytes where it fits in any script: every look asks for thousands of names', () => {
    const encode = vi.spyOn(TextEncoder.prototype, 'encode')
    for (const name of ['A photo of some day.jpg', '字'.repeat(80)]) expect(diskName(name)).toBe(name)
    expect(encode).not.toHaveBeenCalled()
    encode.mockRestore()
  })
})

test('one of several files of a name has a number before its extension, the first that is free', () => {
  const taken = new Set(['a (2).txt', 'a (3).txt'])
  expect(numbered('a.txt', name => taken.has(name))).toBe('a (4).txt')
  expect(numbered('archive.tar.gz', () => false)).toBe('archive.tar (2).gz')
  expect(numbered('.config', () => false)).toBe('.config (2)')
  expect(numbered('Mr. Smith', () => false)).toBe('Mr. Smith (2)')
})

test('the other version of a file says so and from which day it is', () => {
  expect(conflictName('a.txt', '2026-12-24', () => false)).toBe('a (conflict 2026-12-24).txt')
  expect(conflictName('a.txt', '2026-12-24', name => name === 'a (conflict 2026-12-24).txt')).toBe('a (conflict 2026-12-24) (2).txt')
})

test('hidden and unfinished files, and those of the system, stay out', () => {
  for (const name of ['.DS_Store', '.git', ' .hidden', '~$report.docx', 'Thumbs.db', 'desktop.ini', 'film.mp4.crswap', 'x.TMP', 'site.url', 'app.lnk']) {
    expect(isLeftAlone(name), name).toBe(true)
  }
  expect(isLeftAlone('film.mp4.crdownload')).toBe(true)
  for (const name of ['report.docx', 'tmp', 'a.tmp.txt', 'desktop.txt', '~report.docx', 'film.mp4.part']) expect(isLeftAlone(name), name).toBe(false)
})

test('a path is in each folder above it, and in the root', () => {
  expect(dirsOf('a/b/c.txt')).toEqual(['a/b', 'a'])
  expect(dirsOf('c.txt')).toEqual([])
  expect(isIn(new Set(['a']), 'a/b/c.txt')).toBe(true)
  expect(isIn(new Set(['']), 'c.txt')).toBe(true)
  expect(isIn(new Set(['a']), 'ab/c.txt')).toBe(false)
  expect(isIn(new Set(), 'c.txt')).toBe(false)
})
