// Which of the new files of a folder is one that is gone from its place.
import { expect, test } from 'vite-plus/test'

import { findMoved } from '../../src/domain/folder-moved'

/** Files by path. `one@5` holds `one` and was last changed at 5. */
type Files = Record<string, string>

const bytesOf = (text: string) => text.split('@')[0] ?? ''
const seenOf = (text: string) => ({ size: bytesOf(text).length, modified: Number(text.split('@')[1] ?? 1) })
const shaOf = (text: string) => `sha of ${bytesOf(text)}`

const find = (gone: Files, fresh: Files, { isHashed = () => true, isTold = () => true, moving = [] }: {
  isHashed?: (path: string) => boolean
  /** Whether Drive knows the hash of what is gone. */
  isTold?: (path: string) => boolean
  moving?: string[]
} = {}) => {
  const { movedTo, unclear, lost } = findMoved(
    Object.entries(gone).map(([path, text]) => ({ path, node: `node of ${path}`, content: `content of ${path}`, ...seenOf(text) })),
    Object.entries(fresh).map(([path, text]) => [path, seenOf(text)] as const),
    {
      shaOf: ({ path }) => (isTold(path) ? shaOf(gone[path] ?? '') : undefined),
      hashOf: path => (isHashed(path) ? shaOf(fresh[path] ?? '') : undefined),
      isMoving: path => moving.includes(path),
    },
  )
  return { movedTo: Object.fromEntries(movedTo), unclear: [...unclear], lost: [...lost] }
}

test('a file is a new one that holds the same, whatever its name, and no two are the same one', () => {
  expect(find({ 'a.txt': 'one', 'b.txt': 'one', 'c.txt': 'two' }, { 'old/x.txt': 'one', 'y.txt': 'six' })).toEqual({
    movedTo: { 'a.txt': 'old/x.txt' }, unclear: [], lost: ['b.txt', 'c.txt'],
  })
})

test.for([
  ['the end of its path', { 'code/a/x/init.py': 'code', 'code/b/x/init.py': 'code', 'code/b/y/init.py': 'code' }, { 'code/b/y/init.py': 'src/b/y/init.py', 'code/b/x/init.py': 'src/b/x/init.py', 'code/a/x/init.py': 'src/a/x/init.py' }],
  ['its folder and its name', { 'a/b/init.py': 'code', 'a/c/init.py': 'code' }, { 'a/c/init.py': 'x/y/c/init.py', 'a/b/init.py': 'x/z/b/init.py' }],
  ['its name', { 'a.txt': 'same', 'b.txt': 'same' }, { 'b.txt': 'old/b.txt', 'a.txt': 'new/a.txt' }],
  ['its folder', { 'a/x.txt': 'same', 'b/x.txt': 'same' }, { 'b/x.txt': 'b/z.txt', 'a/x.txt': 'a/y.txt' }],
] satisfies [string, Files, Files][])('of several that hold the same it is the one that keeps %s', ([, gone, moves]) => {
  const fresh = Object.fromEntries(Object.entries(moves).map(([from, to]) => [to, gone[from as keyof typeof gone]]))
  expect(find(gone, fresh).movedTo).toEqual(moves)
  expect(find(gone, fresh, { isTold: () => false }).movedTo, 'told by their time').toEqual(moves)
})

test('one that keeps its name comes before one that does not', () => {
  expect(find({ 'a.txt': 'same', 'b.txt': 'same' }, { 'old/b.txt': 'same' })).toEqual({ movedTo: { 'b.txt': 'old/b.txt' }, unclear: [], lost: ['a.txt'] })
})

test('a file with nothing in it is only one of its name', () => {
  expect(find({ 'a/init.py': '', 'a.txt': '' }, { 'b/init.py': '', 'c.txt': '' })).toEqual({ movedTo: { 'a/init.py': 'b/init.py' }, unclear: [], lost: ['a.txt'] })
})

test('only new files of its size have to be hashed, and none once it is found', () => {
  const [gone, fresh] = [{ 'a.txt': 'one', 'b.txt': 'longer' }, { 'x.txt': 'one', 'y.txt': 'six', 'z.txt': 'other size' }]
  expect(find(gone, fresh, { isHashed: () => false })).toEqual({ movedTo: {}, unclear: ['x.txt', 'y.txt'], lost: ['b.txt'] })
  expect(find(gone, fresh, { isHashed: path => path === 'y.txt' })).toEqual({ movedTo: {}, unclear: ['x.txt'], lost: ['b.txt'] })
  expect(find(gone, fresh, { isHashed: path => path === 'x.txt' })).toEqual({ movedTo: { 'a.txt': 'x.txt' }, unclear: [], lost: ['b.txt'] })
})

test('no file is read where only the case of letters is another one, unless its time is too', () => {
  const isHashed = () => false
  expect(find({ 'Trip/a.txt': 'one@5' }, { 'trip/A.txt': 'one@5' }, { isHashed })).toEqual({ movedTo: { 'Trip/a.txt': 'trip/A.txt' }, unclear: [], lost: [] })
  expect(find({ 'Trip/a.txt': 'one@5' }, { 'trip/A.txt': 'one@6' }, { isHashed })).toEqual({ movedTo: {}, unclear: ['trip/A.txt'], lost: [] })
})

test('one whose hash Drive does not know is told by its time', () => {
  const options = { isTold: () => false, isHashed: () => false }
  expect(find({ 'a.txt': 'one@5' }, { 'w.txt': 'longer@5', 'x.txt': 'one@6', 'y.txt': 'six@5' }, options)).toEqual({ movedTo: { 'a.txt': 'y.txt' }, unclear: [], lost: [] })
  expect(find({ 'a.txt': 'one@5' }, { 'x.txt': 'one@6' }, options)).toEqual({ movedTo: {}, unclear: [], lost: ['a.txt'] })
})

test('nothing is decided about what may still be moving', () => {
  expect(find({ 'a.txt': 'one', 'b.txt': 'longer' }, { 'x.txt': 'one' }, { moving: ['x.txt'] })).toEqual({ movedTo: {}, unclear: [], lost: ['b.txt'] })
  expect(find({ 'a.txt': 'one' }, { 'x.txt': 'one' }, { moving: ['a.txt'] })).toEqual({ movedTo: {}, unclear: [], lost: [] })
})

test('a new file that cannot be read is none of them', () => {
  const row = { path: 'a.txt', node: 'a', content: 'c', size: 3, modified: 1 }
  const { movedTo, lost } = findMoved([row], [['x.txt', null]], { shaOf: () => 'sha', hashOf: () => 'sha', isMoving: () => false })
  expect([movedTo.size, [...lost]]).toEqual([0, ['a.txt']])
})
