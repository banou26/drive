// An upload from Photos files itself by year, whatever folders it came in, so Files stays tidy.
import { describe, expect, test } from 'vite-plus/test'

import { intoPhotos } from '../../../src/ui/photos/upload-path'

const picked = (name: string, at: number, path: string[] = []) => ({ file: new File(['x'], name, { lastModified: at }), path })

describe('intoPhotos', () => {
  test('each file goes to Photos and the year it was last modified, its own folders dropped', () => {
    const files = [
      picked('a.jpg', Date.UTC(2024, 5, 15, 12)),
      picked('b.jpg', Date.UTC(2021, 6, 1, 12), ['Trip', 'Day 1']),
      picked('c.mkv', Date.UTC(2026, 2, 3, 12)),
    ]
    expect(intoPhotos(files).map(pick => [pick.file.name, pick.path])).toEqual([
      ['a.jpg', ['Photos', '2024']],
      ['b.jpg', ['Photos', '2021']],
      ['c.mkv', ['Photos', '2026']],
    ])
  })

  test('the year is this device\'s', () => {
    const at = Date.UTC(2024, 11, 31, 23, 30)
    expect(intoPhotos([picked('late.jpg', at)])[0]?.path).toEqual(['Photos', String(new Date(at).getFullYear())])
  })

  test('the file itself is untouched', () => {
    const pick = picked('a.jpg', 0)
    expect(intoPhotos([pick])[0]?.file).toBe(pick.file)
  })
})
