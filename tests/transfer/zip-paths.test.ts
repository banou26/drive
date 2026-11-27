// "Download all" on a link zips exactly the files its manifest lists, each at its path under the link's own folder, and
// two files that would land on one path get names of their own.
import { expect, test } from 'vite-plus/test'

import { linkPaths } from '../../src/transfer/zip-paths'
import { album, linked, trip } from '../ui/share-page/manifest'

test('a folder link puts every file at its folder path, in the manifest order', () => {
  expect(linkPaths(trip())).toEqual(['Trip/notes.txt', 'Trip/Day 1/b.png', 'Trip/Day 1/a.png', 'Trip/Agenda.txt', 'Trip/Day 1/Morning/dawn.png'])
})

test('an album link puts its files in one folder, and the same name twice gets a number', () => {
  expect(linkPaths(album([linked('IMG_1.jpg', -1), linked('img_1.jpg', -1), linked('IMG_2.jpg', -1)])))
    .toEqual(['Kyoto/IMG_1.jpg', 'Kyoto/img_1 (2).jpg', 'Kyoto/IMG_2.jpg'])
})

test('a folder and a file of one name in one folder do not collide', () => {
  const manifest = { ...trip(), folders: [{ name: 'Trip', parent: -1 }, { name: 'a.png', parent: 0 }], files: [linked('a.png', 0), linked('x', 1)] }
  expect(linkPaths(manifest)).toEqual(['Trip/a (2).png', 'Trip/a.png/x'])
})
