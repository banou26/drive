import type { Row } from '../../../src/ui/files/listing'

import { describe, expect, test } from 'vite-plus/test'

import { filterRows, filtersOf, kindFor } from '../../../src/ui/files/kinds'
import { file, folder } from '../view'

const item = (name: string, date = 0): Row => ({ node: file(name, name), date, size: 1 })

describe('display categories', () => {
  test.each([
    ['archive.tar.GZ', 'archive'], ['Travel budget.ODS', 'sheet'], ['Product.key', 'slides'],
    ['concert.m4a', 'audio'], ['photo.HEIC', 'image'], ['IMG_0001.CR3', 'image'], ['design.PSD', 'image'],
    ['vector.svg', 'image'], ['raw.dng', 'image'], ['video.webm', 'video'],
    ['concert.m2ts', 'video'], ['clip.ogv', 'video'], ['sample.ts', 'code'],
    ['paper.pdf', 'pdf'], ['draft.md', 'document'], ['script.tsx', 'code'],
    ['.pdf', 'other'], ['README', 'other'], ['no.such.extension', 'other'],
  ])('%s is shown as %s', (name, kind) => {
    expect(kindFor(item(name))).toBe(kind)
  })

  test('a real folder and the media metadata take precedence over a name', () => {
    expect(kindFor({ node: folder('folder', 'notes.pdf') })).toBe('folder')
    expect(kindFor({ ...item('renamed.txt'), media: 'image' })).toBe('image')
    expect(kindFor({ ...item('recording.ts'), media: 'video' })).toBe('video')
  })

  test('ignores unknown filter keys and leaves the original order alone', () => {
    const list = [item('b.txt'), item('a.txt')]
    const filters = filtersOf(new URLSearchParams('type=__proto__&modified=never'))
    expect(filterRows(list, filters)).toBe(list)
    expect(filterRows(list, { type: 'document' })).toEqual(list)
  })
})

describe('modified dates on the local calendar', () => {
  const now = new Date(2026, 0, 3, 13, 30).getTime()
  const day = (daysAgo: number) => new Date(2026, 0, 3 - daysAgo).getTime()
  const list = [0, 1, 2, 3, 6, 7, 29, 30].map(index => item(`${index}.txt`, day(index)))

  test.each([['today', 1], ['week', 5], ['month', 7], ['year', 3]] as const)('%s includes the start of each day', (modified, count) => {
    expect(filterRows(list, { modified }, now)).toEqual(list.slice(0, count))
  })

  test('intersects type and date', () => {
    const one = item('paper.PDF', day(6))
    const older = item('archive.pdf', day(7))
    expect(filterRows([...list, one, older], filtersOf(new URLSearchParams('type=pdf&modified=week')), now)).toEqual([one])
  })
})
