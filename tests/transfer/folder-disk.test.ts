// What Drive does in a folder of a person's own. Other programs change it at any moment, so each change looks first whether
// the file is still the one it was decided for.
import type { Disk } from '../fake/disk'

import { afterEach, expect, test, vi } from 'vite-plus/test'

import { createFolderDisk } from '../../src/transfer/folder-disk'
import { createDisk } from '../fake/disk'
import { open } from '../fake/directory'

const NOTES = { size: 5, modified: 1 }

/** A folder in which every write has a time of its own. `then` runs once, before the nth look at a file from now on. */
const folder = (files: Record<string, string> = {}, options: { permission?: () => PermissionState, isWindows?: boolean } = {}) => {
  let time = 0
  let cut = { after: Infinity, run: () => {} }
  const now = () => ++time
  const on = createDisk({ now, files })
  const cutIn = () => {
    if (cut.after-- === 0) cut.run()
  }
  return { on, disk: createFolderDisk(open(on, { ...options, now, cutIn }), 'mine', now), then: (after: number, run: () => void) => void (cut = { after, run }) }
}

const bytes = (text: string) => new Blob([text]).stream()
/** What comes in two halves, each once `before` is done. */
const slowly = (text: string, before: () => Promise<void> | void) => {
  const halves = [text.slice(0, 2), text.slice(2)]
  return new ReadableStream<Uint8Array>({ pull: async controller => {
    const half = halves.shift()
    if (half === undefined) return controller.close()
    await before()
    controller.enqueue(new TextEncoder().encode(half))
  } }, { highWaterMark: 0 })
}
const texts = ({ files }: Disk) => Object.fromEntries([...files].map(([path, file]) => [path, file.bytes]))

afterEach(() => {
  vi.unstubAllGlobals()
})

test('a look finds files with their size and time, and folders without a file too', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes', 'trip/old/a.jpg': 'pixels' })
  on.mkdir('empty/inside')
  const { files, dirs, closed } = await disk.look()
  expect([...files]).toEqual([['notes.txt', NOTES], ['trip/old/a.jpg', { size: 6, modified: 2 }]])
  expect([...dirs].sort()).toEqual(['empty', 'empty/inside', 'trip', 'trip/old'])
  expect([...closed]).toEqual([])
})

test('what is hidden, unfinished or of the system stays out of a look, with all in it', async () => {
  const { disk } = folder({ '.git/config': 'g', '.DS_Store': 'd', 'a/~$open.docx': 'o', 'a/film.crswap': 'c', 'Thumbs.db': 't', 'a/b.txt': 'b' })
  expect([...(await disk.look()).files.keys()]).toEqual(['a/b.txt'])
})

test('a file that iCloud took off the disk, one that cannot be read and a closed folder are there, but unknown', async () => {
  const { on, disk } = folder({ '.film.mov.icloud': 'plist', 'locked.txt': 'l', 'private/a.txt': 'a' })
  on.unreadable.add('locked.txt')
  on.closed.add('private')
  const { files, dirs, closed } = await disk.look()
  expect(Object.fromEntries(files)).toEqual({ 'film.mov': null, 'locked.txt': null })
  expect([...dirs]).toEqual(['private'])
  expect([...closed]).toEqual(['private'])
})

test('a file that goes while the look is at it is unknown, and not there at the next', async () => {
  const { on, disk, then } = folder({ 'a.txt': 'a' })
  then(1, () => on.remove('a.txt'))
  expect([...(await disk.look()).files]).toEqual([['a.txt', null]])
  expect([...(await disk.look()).files]).toEqual([])
})

test('a look fails when the folder cannot be read, or the browser would have to ask a person first', async () => {
  const { on, disk } = folder({ 'a.txt': 'a' })
  on.closed.add('')
  await expect(disk.look()).rejects.toMatchObject({ name: 'NoModificationAllowedError' })
  await expect(folder({}, { permission: () => 'prompt' }).disk.look()).rejects.toMatchObject({ name: 'NotAllowedError' })
})

test('a new file comes to its place whole, with the folders it is in, and answers as the next look sees it', async () => {
  const { on, disk } = folder()
  const seen = await disk.write('trip/old/notes.txt', null, bytes('hello'))
  expect(texts(on)).toEqual({ 'trip/old/notes.txt': 'hello' })
  expect((await disk.look()).files.get('trip/old/notes.txt')).toEqual(seen)
})

test('a file is written over only while it is the one that was seen', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes' })
  expect(await disk.write('notes.txt', { ...NOTES, modified: 7 }, bytes('other'))).toBeNull()
  expect(await disk.write('notes.txt', null, bytes('other'))).toBeNull()
  expect(texts(on)).toEqual({ 'notes.txt': 'notes' })
  expect(await disk.write('notes.txt', NOTES, bytes('newer'))).toMatchObject({ size: 5 })
  expect(texts(on)).toEqual({ 'notes.txt': 'newer' })
})

test.for([
  ['notes.txt', 'notes', false],
  ['notes.txt', null, false],
  ['gradlew', 'notes', true],
  ['gradlew', null, false],
  ['setup.py', 'notes', true],
  ['setup.py', null, true],
] satisfies [string, string | null, boolean][])('%s in the place of %s is written there itself: %s', async ([path, old, isThere]) => {
  const { on, disk } = folder(old === null ? {} : { [path]: old })
  const found: boolean[] = []
  await disk.write(path, old === null ? null : NOTES, slowly('newer', () => void found.push(on.files.has(`${path}.crswap`))))
  expect(found).toEqual([isThere, isThere])
  expect(texts(on)).toEqual({ [path]: 'newer' })
})

test('a program can still be run once Drive has a new version of it, and it is left whole when that breaks off', async () => {
  const { on, disk } = folder({ 'bin/gradlew': 'old' })
  on.files.set('bin/gradlew', { bytes: 'old', modified: 1, isProgram: true })
  const seen = { size: 3, modified: 1 }
  await expect(disk.write('bin/gradlew', seen, new ReadableStream({ start: controller => controller.error(new Error('offline')) }))).rejects.toThrow('offline')
  expect(on.files.get('bin/gradlew')).toMatchObject({ bytes: 'old', isProgram: true })
  expect(await disk.write('bin/gradlew', seen, bytes('newer'))).toMatchObject({ size: 5 })
  expect(on.files.get('bin/gradlew')).toMatchObject({ bytes: 'newer', isProgram: true })
  expect([...on.files.keys()]).toEqual(['bin/gradlew'])
})

test('a folder that nobody may enter is told from an empty one and from one that is gone, and nothing stays in any', async () => {
  const { on, disk } = folder({ 'private/a.txt': 'a', 'open/b.txt': 'b' })
  on.mkdir('empty')
  on.shut.add('private')
  expect([...(await disk.look()).files.keys()]).toEqual(['open/b.txt'])
  expect(await Promise.all(['private', 'private/old/deep', 'open', 'empty', 'open/gone/deep', 'gone'].map(disk.isShut))).toEqual([true, true, false, false, false, false])
  expect([...on.files.keys()]).toEqual(['private/a.txt', 'open/b.txt'])
})

test('what a person saves while the new version is still on its way stays, and nothing of that version', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes' })
  const slow = new ReadableStream<Uint8Array>({ pull: controller => {
    on.write('notes.txt', 'saved by a person')
    controller.enqueue(new TextEncoder().encode('newer'))
    controller.close()
  } })
  expect(await disk.write('notes.txt', NOTES, slow)).toBeNull()
  expect(texts(on)).toEqual({ 'notes.txt': 'saved by a person' })
})

test('bytes that break off leave the old file, and nothing beside it', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes' })
  const broken = new ReadableStream<Uint8Array>({ start: controller => controller.error(new Error('offline')) })
  await expect(disk.write('notes.txt', NOTES, broken)).rejects.toThrow('offline')
  expect(texts(on)).toEqual({ 'notes.txt': 'notes' })
})

test.for(['new.txt', 'new.py'])('nothing comes to %s or moves there once it is over', async path => {
  const { on, disk } = folder({ 'notes.txt': 'notes' })
  const over = AbortSignal.abort()
  await expect(disk.write(path, null, new ReadableStream(), over)).rejects.toBeDefined()
  await expect(disk.move('notes.txt', NOTES, path, over)).rejects.toBeDefined()
  expect(texts(on)).toEqual({ 'notes.txt': 'notes' })
})

test('a file that Chrome would ask a person about is written like any other, and nobody finds half of it or an empty one meanwhile', async () => {
  const { on, disk } = folder({ 'old.py': 'notes' })
  const found: string[][] = []
  const look = async () => void found.push([...(await disk.look()).files].map(([path, seen]) => `${path} ${seen?.size}`))
  const written = [await disk.write('trip/new.PY', null, slowly('print', look)), await disk.write('old.py', NOTES, slowly('import', look))]
  expect(found).toEqual([['old.py 5'], ['old.py 5'], ['old.py 5', 'trip/new.PY 5'], ['old.py 5', 'trip/new.PY 5']])
  expect(texts(on)).toEqual({ 'old.py': 'import', 'trip/new.PY': 'print' })
  const { files } = await disk.look()
  expect([files.get('trip/new.PY'), files.get('old.py')]).toEqual(written)
})

test('nothing stays beside such a file when it breaks off, and what a crash of the browser has left there goes', async () => {
  const { on, disk } = folder({ 'old.py': 'notes', 'new.py.crswap': 'half' })
  await expect(disk.write('old.py', NOTES, slowly('import', () => Promise.reject(new Error('offline'))))).rejects.toThrow('offline')
  expect(await disk.write('new.py', null, bytes('print'))).toMatchObject({ size: 5 })
  expect(texts(on)).toEqual({ 'old.py': 'notes', 'new.py': 'print' })
})

test('one that is not as it was seen stays, an empty one too, and its bytes are not asked for any more', async () => {
  const { on, disk } = folder({ 'old.py': 'notes', 'empty.py': '' })
  let ended = 0
  const asked = () => new ReadableStream<Uint8Array>({ cancel: () => void ended++ })
  expect(await disk.write('old.py', { ...NOTES, modified: 7 }, asked())).toBeNull()
  expect(await disk.write('empty.py', null, asked())).toBeNull()
  expect(texts(on)).toEqual({ 'old.py': 'notes', 'empty.py': '' })
  expect(ended).toBe(2)
})

test('an empty file that another program has opened as soon as it was made is written over', async () => {
  const { on } = folder()
  const refusing = Object.assign(open(on), { removeEntry: () => Promise.reject(new DOMException('in use', 'NoModificationAllowedError')) })
  expect(await createFolderDisk(refusing).write('new.py', null, bytes('print'))).toMatchObject({ size: 5 })
  expect(texts(on)).toEqual({ 'new.py': 'print' })
})

const MOMENTS = Array.from({ length: 16 }, (_, after) => after)
/** What a person saves has a new time, and what comes from a backup the one it had. */
const SAVED = [{ bytes: 'saved' }, { bytes: 'saved long ago', modified: 1 }]
const SAVED_ON = [false, true].flatMap(isWindows => SAVED.map(file => ({ isWindows, file })))
const save = (on: Disk, path: string, file: typeof SAVED[number]) => (file.modified === undefined ? on.write(path, file.bytes) : on.place(path, { ...file, modified: file.modified }))

test.for(['notes.txt', 'notes.py'].flatMap(name => MOMENTS.map(after => [name, after] as const)))('what a person saves as %s while Drive writes there stays, whenever it comes (%i)', async ([name, after]) => {
  for (const { seen, isWindows, file } of [NOTES, null].flatMap(each => SAVED_ON.map(saved => ({ seen: each, ...saved })))) {
    const { on, disk, then } = folder(seen ? { [name]: 'notes' } : {}, { isWindows })
    let isSaved = false
    then(after, () => {
      save(on, name, file)
      isSaved = true
    })
    const written = await disk.write(name, seen, bytes('newer'))
    expect(texts(on)).toEqual({ [name]: isSaved ? file.bytes : 'newer' })
    // What is agreed on is never the person's.
    expect(isSaved && written !== null && (await disk.look()).files.get(name)).not.toEqual(written)
  }
})

test('a file moves only while it is the one that was seen, and never onto another file or folder', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes', 'other.py': 'other' })
  on.mkdir('trip')
  expect(await disk.move('notes.txt', { ...NOTES, size: 6 }, 'new.txt')).toBeNull()
  expect(await disk.move('notes.txt', { ...NOTES, size: 6 }, 'new.py')).toBeNull()
  expect(await disk.move('notes.txt', NOTES, 'other.py')).toBeNull()
  expect(await disk.move('notes.txt', NOTES, 'trip')).toBeNull()
  expect(texts(on)).toEqual({ 'notes.txt': 'notes', 'other.py': 'other' })
  expect(await disk.move('notes.txt', NOTES, 'trip/old/notes.txt')).toEqual(NOTES)
  expect((await disk.look()).files.get('trip/old/notes.txt')).toEqual(NOTES)
  const moved = await disk.move('trip/old/notes.txt', NOTES, 'trip/notes.py')
  expect(texts(on)).toEqual({ 'other.py': 'other', 'trip/notes.py': 'notes' })
  expect((await disk.look()).files.get('trip/notes.py')).toEqual(moved)
})

test.for(['new.txt', 'new.py'].flatMap(to => MOMENTS.map(after => [to, after] as const)))('what a person saves at either place while a file moves to %s stays, whenever it comes (%i)', async ([to, after]) => {
  for (const { path, isWindows, file } of ['notes.txt', to].flatMap(each => SAVED_ON.map(saved => ({ path: each, ...saved })))) {
    const { on, disk, then } = folder({ 'notes.txt': 'notes' }, { isWindows })
    let isSaved = false
    then(after, () => {
      save(on, path, file)
      isSaved = true
    })
    const moved = await disk.move('notes.txt', NOTES, to).catch(() => null)
    const all = Object.values(texts(on))
    expect(all.includes(file.bytes)).toBe(isSaved)
    // Once it has moved, what a person saves there is a change of it.
    if (!isSaved || (path === to && !moved)) expect(all).toContain('notes')
    // What is agreed on is never the person's.
    if (moved && texts(on)[to] === file.bytes) expect((await disk.look()).files.get(to)).not.toEqual(moved)
  }
})

test('a script that moves is there twice for a moment, and stays at its old place when a person removes the new one meanwhile', async () => {
  const kept = await Promise.all(MOMENTS.map(async after => {
    const { on, disk, then } = folder({ 'notes.txt': 'notes' })
    let wasTwice = false
    then(after, () => {
      wasTwice = on.files.has('notes.txt') && on.files.get('new.py')?.bytes === 'notes'
      if (wasTwice) on.remove('new.py')
    })
    await disk.move('notes.txt', NOTES, 'new.py').catch(() => null)
    return wasTwice ? texts(on) : null
  }))
  // Right before the old one goes Drive looks at that one, and at nothing else.
  expect(kept.filter(each => each !== null)).toEqual([{ 'notes.txt': 'notes' }, { 'notes.txt': 'notes' }, { 'notes.txt': 'notes' }, {}, {}])
})

test('a file is removed only while it is the one that was seen', async () => {
  const { on, disk } = folder({ 'trip/notes.txt': 'notes' })
  expect(await disk.remove('trip/notes.txt', { ...NOTES, modified: 9 })).toBe(false)
  expect(await disk.remove('gone/notes.txt', NOTES)).toBe(false)
  expect(texts(on)).toEqual({ 'trip/notes.txt': 'notes' })
  expect(await disk.remove('trip/notes.txt', NOTES)).toBe(true)
  expect(texts(on)).toEqual({})
})

test('the bytes of a file are read only while it is the one that was seen', async () => {
  const { on, disk } = folder({ 'notes.txt': 'notes' })
  expect(await disk.read('notes.txt', { ...NOTES, size: 4 })).toBeNull()
  expect(await disk.read('gone.txt', NOTES)).toBeNull()
  const file = await disk.read('notes.txt', NOTES)
  expect(await file?.slice(0, 5).text()).toBe('notes')
  on.write('notes.txt', 'newer')
  await expect(file?.text()).rejects.toMatchObject({ name: 'NotReadableError' })
})

test('a folder goes when it is empty but for what the system made in it, or a browser that broke off', async () => {
  const { on, disk } = folder({ 'mac/.DS_Store': 'd', 'mac/setup.py.crswap': 'half', 'code/.git/config': 'g', 'code/.DS_Store': 'd' })
  on.mkdir('empty')
  expect(await disk.rmdir('empty')).toBe(true)
  expect(await disk.rmdir('mac')).toBe(true)
  expect(await disk.rmdir('not/there')).toBe(true)
  expect(await disk.rmdir('code')).toBe(false)
  expect([...on.dirs].sort()).toEqual(['code', 'code/.git'])
  expect(texts(on)).toEqual({ 'code/.git/config': 'g', 'code/.DS_Store': 'd' })
})

test('a folder with a file that the browser does not list stays', async () => {
  const { on } = folder()
  on.mkdir('trip')
  const refusing = Object.assign(open(on), { removeEntry: () => Promise.reject(new DOMException('not empty', 'InvalidModificationError')) })
  expect(await createFolderDisk(refusing).rmdir('trip')).toBe(false)
})

test('the mark is hidden from a look, and goes with all that this computer keeps there for itself, but nothing of another one', async () => {
  const theirs = ['.fkn-drive/theirs', '.fkn-drive/theirs.1.tmp']
  const { on, disk } = folder({ 'a.txt': 'a', '.fkn-drive/mine.1.mkv': '', '.fkn-drive/mine.1.mkv.crswap': 'half of a film', ...Object.fromEntries(theirs.map(path => [path, ''])) })
  const paths = () => Object.keys(texts(on)).sort()
  expect(await disk.isMarked()).toBe(false)
  await disk.mark()
  expect(await disk.isMarked()).toBe(true)
  expect([...(await disk.look()).files.keys()]).toEqual(['a.txt'])
  await disk.tidy()
  expect(await disk.isMarked()).toBe(true)
  expect(paths()).toEqual(['.fkn-drive/mine', ...theirs, 'a.txt'])
  await disk.tidy(true)
  expect(paths()).toEqual([...theirs, 'a.txt'])
  await createFolderDisk(open(on), 'theirs').tidy(true)
  expect(texts(on)).toEqual({ 'a.txt': 'a' })
  expect([...on.dirs]).toEqual([])
})

test('what is answered of a file is what Drive wrote, also when a program changes it as soon as it is there', async () => {
  const { on, disk } = folder()
  const put = on.files.set.bind(on.files)
  on.files.set = (path, file) => put(path, path === 'a.txt' ? { bytes: 'of a program', modified: 99 } : file)
  const written = await disk.write('a.txt', null, bytes('ours'))
  expect(written?.size).toBe(4)
  expect((await disk.look()).files.get('a.txt')).toEqual({ size: 12, modified: 99 })
})

test('changes are told where the browser tells them, but not those of what is left alone', async () => {
  let tell = (_: unknown[]) => {}
  const disconnect = vi.fn()
  vi.stubGlobal('FileSystemObserver', class {
    constructor(heard: typeof tell) {
      tell = heard
    }
    observe = () => Promise.resolve()
    disconnect = disconnect
  })
  const changed = vi.fn()
  const stop = folder().disk.watch(changed)
  tell([{ type: 'appeared', relativePathComponents: ['.fkn-drive', 'x.tmp'] }])
  expect(changed).not.toHaveBeenCalled()
  tell([{ type: 'modified', relativePathComponents: ['.git', 'index'] }, { type: 'modified', relativePathComponents: ['trip', 'a.txt'] }])
  expect(changed).toHaveBeenCalledTimes(1)
  stop()
  expect(disconnect).toHaveBeenCalled()
})

test('without a way to hear of changes nobody is told, and nothing fails', () => {
  vi.stubGlobal('FileSystemObserver', undefined)
  expect(() => folder().disk.watch(() => {})()).not.toThrow()
})
