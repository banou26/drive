// A folder on this device and Drive become the same and stay so, with the real engine: what it does when, and what it leaves
// alone while something is wrong.
import type { Backend } from '../../src/backends/port'
import type { Longest } from '../fake/disk'
import type { FolderComputer } from './folder-sync-rig'

import { afterEach, expect, test, vi } from 'vite-plus/test'

import { dirOf } from '../../src/domain/folder-names'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { sweepTrash } from '../../src/transfer/purge'
import { createFolderWorld } from './folder-sync-rig'
import { turns } from './random'

const MINUTE = 60_000
const GIGABYTE = 2 ** 30

afterEach(() => {
  vi.unstubAllGlobals()
})

/** One computer with a folder that is the same as Drive by now, and a person at Drive's page. */
const together = async (files: Record<string, string> = {}, inDrive: Record<string, string> = {}, options: { isWindows?: boolean, longest?: Longest } = {}) => {
  const world = createFolderWorld()
  const web = await world.page()
  for (const [path, text] of Object.entries(inDrive)) web.put(path, text)
  await web.device.library.commit([])
  const mac = await world.computer('mac', { files, ...options })
  mac.start()
  await world.pass(MINUTE)
  await web.sync()
  return { world, web, mac, inDrive: () => world.inDrive(web.device.library) }
}

test('a folder with files and a Drive with others come to hold both', async () => {
  const { mac, inDrive } = await together({ 'a.txt': 'of the folder', 'trip/old/b.txt': 'deep' }, { 'c.txt': 'of Drive', 'work/d.txt': 'deep too' })
  const all = { 'a.txt': 'of the folder', 'c.txt': 'of Drive', 'trip/old/b.txt': 'deep', 'work/d.txt': 'deep too' }
  expect(mac.files()).toEqual(all)
  expect(inDrive()).toEqual(all)
  expect(mac.dirs()).toEqual(['trip', 'trip/old', 'work'])
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect(mac.brought.sort()).toEqual(['a.txt', 'b.txt'])
})

test.for([
  ['files that both have already', { 'a.txt': 'the same' }, { 'a.txt': 'the same' }],
  ['two files of one name', { 'a.txt': 'of the folder' }, { 'a.txt': 'of Drive' }],
  ['folders of the disk', { 'trip/old/a.txt': 'deep', 'trip/b.txt': 'one' }, {}],
  ['folders of Drive', {}, { 'trip/old/a.txt': 'deep', 'trip/b.txt': 'one' }],
] as const)('with %s nobody hears that all is done before it is', async ([, files, inDrive]) => {
  const { mac } = await together(files, inDrive)
  expect(mac.states.map(({ status }) => status).filter((status, index, all) => status !== all[index - 1])).toEqual(['working', 'same'])
})

test('a folder renamed on the disk beside others stays the same one in Drive, with all in it, also what was changed there, so its link and star stay', async () => {
  const names = ['Trip', 'Trip/Old', 'Trip/a.txt', 'Trip/b.txt', 'Trip/Old/c.txt']
  const { world, web, mac } = await together({ 'notes.txt': 'notes', 'Trip/a.txt': 'one', 'Trip/b.txt': 'two', 'Trip/Old/c.txt': 'number six' })
  const before = names.map(web.idAt)
  mac.folder.rename('Trip', 'Holiday')
  mac.folder.write('Holiday/Old/c.txt', 'changed')
  await world.pass(MINUTE)
  await web.sync()
  expect(names.map(name => web.idAt(name.replace('Trip', 'Holiday')))).toEqual(before)
  expect([...web.view().nodes.values()].filter(({ trashedAt }) => trashedAt !== null)).toEqual([])
})

test('files that both have already are only noted, and nothing is stored twice', async () => {
  const { world, mac, inDrive } = await together({ 'a.txt': 'the same' }, { 'a.txt': 'the same' })
  expect(inDrive()).toEqual({ 'a.txt': 'the same' })
  expect(mac.brought).toEqual([])
  expect(world.server.objectUrls('alice')).toHaveLength(1)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('changes go both ways', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three', 'd.txt': 'four' })
  mac.folder.write('a.txt', 'one, changed')
  mac.folder.rename('b.txt', 'trip/b.txt')
  mac.folder.remove('c.txt')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'one, changed', 'd.txt': 'four', 'trip/b.txt': 'two' })

  web.edit('a.txt', 'one, changed again')
  web.rename('d.txt', 'e.txt')
  web.trash('trip')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(MINUTE)
  expect(mac.files()).toEqual({ 'a.txt': 'one, changed again', 'e.txt': 'four' })
  expect(mac.dirs()).toEqual([])
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('of two computers that save one file at once both versions stay, also when one is closed and Drive starts elsewhere', async () => {
  const { world, mac } = await together({ 'a.txt': 'first' })
  const pc = await world.computer('pc', { ahead: 10 * MINUTE })
  pc.start()
  await world.pass(MINUTE)

  // The version of the pc is the later one, and gets to Drive only once the mac has stored its own and is closed.
  const online = pc.offline()
  pc.folder.write('a.txt', 'of the pc')
  await world.pass(MINUTE)
  await vi.waitUntil(() => pc.device.platform.held('files.write') > 0)
  mac.folder.write('a.txt', 'of the mac')
  await world.pass(MINUTE)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  mac.close()
  online()

  const elsewhere = await world.page()
  await vi.waitUntil(async () => {
    await elsewhere.sync()
    return elsewhere.view().contents.size === 3
  })
  expect(world.inDrive(elsewhere.device.library)).toEqual({ 'a.txt': 'of the pc' })
  await sweepTrash(elsewhere.device.parts, world.server.time())
  await elsewhere.device.pass()

  await mac.crash()
  await world.pass(MINUTE)
  await pc.device.library.sync()
  await world.pass(MINUTE)
  const both = { [`a (conflict ${new Date(world.server.time()).toLocaleDateString('sv')}).txt`]: 'of the mac', 'a.txt': 'of the pc' }
  expect(mac.files()).toEqual(both)
  expect(pc.files()).toEqual(both)
})

/** What `put` does in place of storing a file on FKN, for this computer. */
const storing = (computer: FolderComputer, put: (store: Backend['put']) => Backend['put']) =>
  void computer.device.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: put(backend.put) }))

/** Counts how often this computer asks FKN for a file. */
const fetching = (computer: FolderComputer, size?: number) => {
  const asked = { count: 0 }
  computer.device.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: async (...args) => {
    asked.count++
    const source = await backend.open(...args)
    return size === undefined ? source : { size, read: () => source.read(0, source.size) }
  } }))
  return asked
}

test('a file whose name the browser refuses on this system is not fetched, and nothing is left to do', async () => {
  const { world, web, mac } = await together({ 'a.txt': 'one' })
  const asked = fetching(mac)
  let refused = 0
  mac.refuses = name => {
    if (name.endsWith('.ini')) refused++
    return name.endsWith('.ini')
  }
  for (const path of ['tox.ini', 'b.txt', 'trip/tox.ini', 'code.ini/c.txt']) web.put(path, 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(60 * MINUTE)
  expect(refused).toBeLessThan(10)
  expect(mac.files()).toEqual({ 'a.txt': 'one', 'b.txt': 'of Drive' })
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { 'tox.ini': 'name', 'trip/tox.ini': 'name', 'code.ini': 'name' } })
  expect(asked.count).toBe(1)
})

test('files of a type that Chrome asks a person about before it moves one come, move and change like any other', async () => {
  const scripts = Object.fromEntries([1, 2, 3, 4, 5].map(count => [`${count}.py`, `script ${count}`]))
  const { world, web, mac, inDrive } = await together({ '1.py': 'of the folder' }, { ...scripts, 'note.txt': 'a note' })
  expect(Object.keys(inDrive())).toHaveLength(7)
  expect(mac.files()).toEqual(inDrive())
  const fetched = fetching(mac)
  const hash = vi.spyOn(mac.media, 'hash')
  web.move('2.py', 'work')
  web.rename('note.txt', 'note.py')
  web.edit('3.py', 'script 3, changed')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(MINUTE)
  expect(mac.files()).toMatchObject({ 'work/2.py': 'script 2', 'note.py': 'a note', '3.py': 'script 3, changed' })
  expect(mac.files()).toEqual(inDrive())
  expect([fetched.count, hash.mock.calls.length]).toEqual([1, 0])
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test.for([
  ['on a Mac', false, false],
  ['on Windows', true, false],
  ['on Windows while a program has it open', true, true],
] as const)('a script that was changed on both sides is there twice in the end, and never more often: %s', async ([, isWindows, isHeld]) => {
  const { world, web, mac, inDrive } = await together({ 'a.py': 'one' }, {}, { isWindows })
  mac.folder.write('a.py', 'of the folder')
  web.edit('a.py', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  if (isHeld) {
    mac.folder.held.set('a.py', true)
    await world.pass(30 * MINUTE)
    expect(Object.keys(mac.files())).toEqual(['a.py'])
    expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'a.py': 'closed' } })
    mac.folder.held.clear()
  }
  await world.pass(30 * MINUTE)
  await web.sync()
  const both = { [`a (conflict ${new Date(world.server.time()).toLocaleDateString('sv')}).py`]: 'of the folder', 'a.py': 'of Drive' }
  expect(mac.files()).toEqual(both)
  expect(inDrive()).toEqual(both)
})

test('a program that rewrites each new file at once does not make Drive set the same one aside again and again', async () => {
  const { world, web, mac } = await together({ 'a.py': 'one' })
  const put = mac.folder.files.set.bind(mac.folder.files)
  mac.folder.files.set = (path, file) => put(path, path.includes('(conflict ') && file.bytes === 'of the folder' ? { bytes: 'rewritten', modified: file.modified } : file)
  mac.folder.write('a.py', 'of the folder')
  web.edit('a.py', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(30 * MINUTE)
  expect(mac.files()).toMatchObject({ 'a.py': 'of the folder' })
  expect(Object.keys(mac.files()).length).toBeLessThan(15)
})

test('a large file is not read again once it has come or moved on Windows, where that gives it a new time', async () => {
  const film = 'film'.repeat(2 ** 18)
  const { world, web, mac, inDrive } = await together({}, { 'old.mp4': film }, { isWindows: true })
  const hash = vi.spyOn(mac.media, 'hash')
  web.put('new.mp4', `${film}, the end`)
  web.move('old.mp4', 'films')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(MINUTE)
  expect(Object.keys(mac.files())).toEqual(['films/old.mp4', 'new.mp4'])
  expect(Object.keys(inDrive())).toEqual(['films/old.mp4', 'new.mp4'])
  expect(hash).not.toHaveBeenCalled()
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test.for(['comes', 'has another name'])('a tab lets go of the folder while Chrome still asks about a file that %s, of a type that it did not ask about before', async what => {
  const { world, web, mac } = await together({ 'a.txt': 'one' })
  if (what === 'comes') web.put('setup.new', 'of Drive')
  else web.rename('a.txt', 'a.new')
  await web.device.library.commit([])
  await mac.device.library.sync()
  const passing = world.pass(MINUTE)
  await vi.waitUntil(() => mac.state()?.left === 1)
  await turns(50)
  await mac.sync?.close()
  await passing
  expect(mac.files()).toEqual({ 'a.txt': 'one' })
})

/** On Windows. */
const LONGEST: Longest = { file: 259, dir: 247 }
/** A path of that many characters. */
const longPath = (length: number, start: string, end = '') => start + 'x'.repeat(length - start.length - end.length) + end

test('files that cannot be opened any more because of their long path, as in a folder with a new name, are not deleted, and sync again once it is short', async () => {
  const [deep, deeper] = [longPath(230, 'trip/old/', '.txt'), longPath(210, 'trip/old/', '/plan.txt')]
  const all = { 'a.txt': 'one', 'trip/b.txt': 'two', [deep]: 'three', [deeper]: 'four' }
  const { world, web, mac, inDrive } = await together(all, {}, { longest: LONGEST })
  expect(inDrive()).toEqual(all)
  const moved = (to: string) => Object.fromEntries(Object.entries(all).map(([path, text]) => [path.replace(/^trip/, to), text]))
  const to = `trip to Lisbon${' and back'.repeat(5)}`
  mac.folder.rename('trip', to)
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual(moved(to))
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { [deep.replace(/^trip/, to)]: 'length', [dirOf(deeper.replace(/^trip/, to))]: 'length' } })

  mac.folder.rename(to, 'Lisbon')
  mac.folder.write(deep.replace(/^trip/, 'Lisbon'), 'three, changed')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ ...moved('Lisbon'), [deep.replace(/^trip/, 'Lisbon')]: 'three, changed' })
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect([...web.view().nodes.values()].filter(({ trashedAt }) => trashedAt !== null)).toEqual([])
})

test('what has too long a path for the folder is not fetched, and nothing is left to do', async () => {
  const { world, web, mac } = await together({ 'a.txt': 'one' }, {}, { longest: LONGEST })
  const asked = fetching(mac)
  const dir = longPath(100, 'work/')
  const [fits, script] = [longPath(259, `${dir}/`, '.txt'), longPath(252, `${dir}/`, '.py')]
  const [last, tooDeep] = [longPath(247, `${dir}/`), longPath(248, `${dir}/y`)]
  const [file, code] = [longPath(260, `${dir}/`, '.txt'), longPath(253, `${dir}/`, '.py')]
  for (const path of [fits, script, file, code, `${last}/c.txt`, `${tooDeep}/d.txt`]) web.put(path, 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(60 * MINUTE)
  expect(mac.files()).toEqual({ 'a.txt': 'one', [fits]: 'of Drive', [script]: 'of Drive', [`${last}/c.txt`]: 'of Drive' })
  expect(mac.dirs()).toEqual(['work', dir, last])
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { [file]: 'length', [code]: 'length', [tooDeep]: 'length' } })
  expect(asked.count).toBe(3)
})

test('a file that gets too long a path in Drive stays where it is in the folder, and goes on from there', async () => {
  const name = longPath(150, 'b', '.txt')
  const { world, web, mac, inDrive } = await together({ [`trip/${name}`]: 'one', 'trip/a.txt': 'two' }, {}, { longest: LONGEST })
  const long = longPath(150, 'trip to Lisbon')
  web.rename('trip', long)
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(MINUTE)
  expect(mac.files()).toEqual({ [`trip/${name}`]: 'one', [`${long}/a.txt`]: 'two' })
  mac.folder.write(`trip/${name}`, 'changed')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ [`${long}/${name}`]: 'changed', [`${long}/a.txt`]: 'two' })
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { [`${long}/${name}`]: 'length' } })
})

test('files and folders that the browser refuses to show from one day on are not deleted', async () => {
  const all = { 'a.txt': 'one', 'tox.ini': 'two', 'code.ini/c.txt': 'three' }
  const { world, web, mac, inDrive } = await together(all)
  mac.refuses = name => name.endsWith('.ini')
  mac.folder.write('b.txt', 'four')
  await world.pass(60 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ ...all, 'b.txt': 'four' })
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { 'tox.ini': 'name', 'code.ini': 'name' } })
})

test('what is in a folder that nobody may enter any more is not deleted, though the browser shows it as empty', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one', 'private/b.txt': 'two', 'private/old/c.txt': 'three' })
  mac.folder.shut.add('private')
  mac.folder.remove('a.txt')
  await world.pass(60 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'private/b.txt': 'two', 'private/old/c.txt': 'three' })
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { private: 'closed' } })
  mac.folder.shut.clear()
  mac.folder.remove('private/old')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'private/b.txt': 'two' })
})

test('what cannot be opened or changed is named, a folder without what is in it, until it can be', async () => {
  const { world, web, mac } = await together({ 'a.txt': 'one', 'b.txt': 'two', 'closed/c.txt': 'three', 'closed/d.txt': 'four' })
  mac.folder.unreadable.add('a.txt')
  mac.folder.held.set('b.txt', true)
  mac.folder.closed.add('closed')
  web.edit('b.txt', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(60 * MINUTE)
  expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'a.txt': 'closed', 'b.txt': 'closed', 'closed': 'closed' } })
  for (const each of [mac.folder.unreadable, mac.folder.held, mac.folder.closed]) each.clear()
  await world.pass(10 * MINUTE)
  expect(mac.files()['b.txt']).toBe('of Drive')
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('files of Drive that nobody may put into their folder are named, a script too, which is written at its place', async () => {
  const { world, web, mac } = await together({ 'private/.hidden': '' })
  mac.folder.shut.add('private')
  web.put('private/new.txt', 'of Drive')
  web.put('private/new.py', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(60 * MINUTE)
  expect(mac.state()).toEqual({ status: 'working', left: 2, skipped: { 'private/new.txt': 'closed', 'private/new.py': 'closed' } })
})

test('what cannot be opened at one look only, as while it is saved, is not named', async () => {
  const { world, mac } = await together({ 'a.txt': 'one', 'trip/b.txt': 'two' })
  mac.folder.unreadable.add('a.txt')
  mac.folder.closed.add('trip')
  mac.sync?.kick()
  await world.pass(1_000)
  for (const each of [mac.folder.unreadable, mac.folder.closed]) each.clear()
  await world.pass(MINUTE)
  expect(mac.states.filter(({ skipped }) => skipped.count > 0)).toEqual([])
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('of very many that cannot be opened all are counted, and the first are named', async () => {
  const names = Array.from({ length: 120 }, (_, at) => `${String(at).padStart(3, '0')}.txt`)
  const { world, mac } = await together(Object.fromEntries(names.toReversed().map(name => [name, name])))
  for (const name of names) mac.folder.unreadable.add(name)
  await world.pass(MINUTE)
  const { count, first } = mac.states.at(-1)?.skipped ?? {}
  expect(count).toBe(120)
  expect(first?.map(({ path }) => path)).toEqual(names.slice(0, 100))
})

test('a version that has to be kept beside another one, and would get too long a name, is named by the file it is of', async () => {
  const name = longPath(250, `${longPath(60, 'trip')}/a`, '.txt')
  const { world, web, mac } = await together({ [name]: 'one' }, {}, { longest: LONGEST })
  mac.folder.write(name, 'of the folder')
  web.edit(name, 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(MINUTE)
  expect(mac.files()).toEqual({ [name]: 'of the folder' })
  expect(mac.state()).toEqual({ status: 'same', left: 0, skipped: { [name]: 'length' } })
})

test('a folder is tried only once, however many of its files are deleted at once', async () => {
  const names = Array.from({ length: 20 }, (_, at) => `trip/${at}.txt`)
  const { world, web, mac, inDrive } = await together(Object.fromEntries([...names, 'trip/stays.txt'].map(name => [name, name])))
  let tries = 0
  mac.refuses = name => {
    if (/^\.fkn-[\da-f]{6}$/.test(name)) tries++
    return false
  }
  for (const name of names) mac.folder.remove(name)
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'trip/stays.txt': 'trip/stays.txt' })
  expect(tries).toBeGreaterThan(0)
  expect(tries).toBeLessThan(5)
})

test('what is deleted with its folder is deleted in Drive too, also beside a file that the browser does not let into the folder', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one', 'trip/b.txt': 'two' })
  mac.refuses = name => name.endsWith('.ini')
  web.put('trip/c.ini', 'three')
  await web.device.library.commit([])
  await world.pass(MINUTE)
  mac.folder.remove('trip')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'one', 'trip/c.ini': 'three' })
})

test('a file that a program changes all the time is stored each time when it is small, a few times an hour or once a day when it is large, and as it is in the end', async () => {
  const { world, web, mac, inDrive } = await together()
  await world.server.setQuotaLimit(Number.MAX_SAFE_INTEGER)
  // These only say that they are so large.
  storing(mac, put => (file, options) => put((file as File).slice(), options))
  const files = { 'huge.img': 100 * GIGABYTE, 'large.db': GIGABYTE / 4, 'small.txt': undefined }
  const change = (text: string) => {
    for (const [path, size] of Object.entries(files)) mac.folder.files.set(path, { bytes: text, modified: world.server.time(), size })
  }
  for (let minute = 0; minute < 60; minute++) {
    change(`minute ${minute}`)
    await world.pass(MINUTE)
  }
  const stored = (path: string) => mac.brought.filter(name => name === path).length
  expect(stored('small.txt')).toBe(60)
  expect(stored('large.db')).toBeGreaterThan(3)
  expect(stored('large.db')).toBeLessThanOrEqual(8)
  expect(stored('huge.img')).toBe(2)
  await world.pass(15 * MINUTE)
  await web.sync()
  expect(inDrive()).toMatchObject({ 'large.db': 'minute 59', 'small.txt': 'minute 59' })
  await world.pass(24 * 60 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'huge.img': 'minute 59', 'large.db': 'minute 59', 'small.txt': 'minute 59' })
})

test('once the disk is full large files are fetched in vain a few times a day at most, whatever their number, and come once there is room', async () => {
  const { world, web, mac, inDrive } = await together()
  const asked = fetching(mac, GIGABYTE)
  mac.room = 100
  for (let at = 0; at < 12; at++) web.put(`${at}.mkv`, `${at}`.padEnd(101 + at, '.'))
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(24 * 60 * MINUTE)
  expect(mac.state()).toEqual({ status: 'disk-full', left: 12 })
  const first = asked.count
  expect(first).toBeLessThanOrEqual(4 * 14)
  // From then on it is as many as begin at once, each day.
  await world.pass(24 * 60 * MINUTE)
  expect(asked.count - first).toBe(4)
  // A file that is new in the folder needs no room there.
  mac.folder.write('new.txt', 'of the folder')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()['new.txt']).toBe('of the folder')
  mac.room = Infinity
  mac.sync?.kick()
  await world.pass(MINUTE)
  expect(Object.keys(mac.files())).toHaveLength(13)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('a file that does not fit on the disk holds up no smaller one, is not fetched any sooner for that, and comes by itself once there is room', async () => {
  const { world, web, mac } = await together()
  const asked = fetching(mac)
  const put = async (path: string, text: string) => {
    web.put(path, text)
    await web.device.library.commit([])
    await mac.device.library.sync()
  }
  mac.room = 500
  await put('film.mkv', 'x'.repeat(1000))
  await world.pass(12 * 60 * MINUTE)
  expect(mac.state()).toEqual({ status: 'disk-full', left: 1 })
  // Right after a try, so that the next one is minutes away.
  const tried = asked.count
  for (let times = 0; times < 100 && asked.count === tried; times++) await world.pass(MINUTE / 6)
  await put('note.txt', 'fits')
  await world.pass(MINUTE)
  expect(Object.keys(mac.files())).toEqual(['note.txt'])
  expect(mac.state()).toEqual({ status: 'disk-full', left: 1 })
  expect(asked.count - tried).toBe(2)
  mac.room = 0
  await put('other.txt', 'fits no more')
  await world.pass(60 * MINUTE)
  await put('last.txt', 'nor does this one')
  await world.pass(MINUTE)
  expect(mac.state()).toEqual({ status: 'disk-full', left: 3 })
  mac.room = Infinity
  await world.pass(11 * MINUTE)
  expect(Object.keys(mac.files())).toEqual(['film.mkv', 'last.txt', 'note.txt', 'other.txt'])
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  // Full once more, it is looked at as often as the first time.
  mac.room = 0
  await put('next.txt', 'is there soon')
  await world.pass(MINUTE / 2)
  expect(mac.state()).toEqual({ status: 'disk-full', left: 1 })
  mac.room = Infinity
  await world.pass(MINUTE)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('after a storage could not be reached for long a large file comes soon once it can, as nothing of it was fetched in vain', async () => {
  const { world, web, mac } = await together()
  mac.device.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: () => Promise.reject(platformError('unavailable', 'It cannot be reached.')) }))
  web.put('film.mkv', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(12 * 60 * MINUTE)
  expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'film.mkv': 'failed' } })
  fetching(mac, GIGABYTE)
  await world.pass(11 * MINUTE)
  expect(mac.files()).toEqual({ 'film.mkv': 'of Drive' })
})

test('a large file that cannot be written is fetched less and less often, down to once a day', async () => {
  const { world, web, mac } = await together()
  const asked = fetching(mac, 3 * GIGABYTE)
  web.put('a.txt', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  mac.folder.files.set = () => {
    throw new DOMException('It is blocked.', 'AbortError')
  }
  await world.pass(24 * 60 * MINUTE)
  const first = asked.count
  expect(first).toBeLessThanOrEqual(14)
  await world.pass(4 * 24 * 60 * MINUTE)
  expect(asked.count - first).toBe(4)
  expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'a.txt': 'failed' } })
})

test('a tree of folders comes over whole, in both directions', async () => {
  const deep = { '1/2/3/4/5/6/a.txt': 'far down', '1/2/b.txt': 'half way' }
  const there = await together(deep)
  expect(there.inDrive()).toEqual(deep)
  const back = await together({}, deep)
  expect(back.mac.files()).toEqual(deep)
  expect(back.mac.state()).toEqual({ status: 'same', left: 0 })
})

test('a file that a program is still writing is left alone until it is done', async () => {
  const { world, mac, web, inDrive } = await together()
  for (let size = 1; size <= 40; size++) {
    mac.folder.write('film.mov', 'x'.repeat(size))
    await world.pass(1_500)
  }
  await web.sync()
  expect(inDrive()).toEqual({})
  expect(mac.media.calls.describe).toBe(0)
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'film.mov': 'x'.repeat(40) })
})

test('a file that is saved again while it is stored comes over as it is in the end', async () => {
  const { world, mac, web, inDrive } = await together()
  let isFirst = true
  storing(mac, store => async (...args) => {
    if (isFirst) mac.folder.write('a.txt', 'saved again')
    isFirst = false
    return store(...args)
  })
  mac.folder.write('a.txt', 'saved once')
  await world.pass(2 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'saved again' })
  expect(mac.files()).toEqual({ 'a.txt': 'saved again' })
})

test('nothing happens while the browser would have to ask, and all goes on once it was', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one' })
  mac.permission = 'prompt'
  mac.folder.write('b.txt', 'two')
  web.put('c.txt', 'three')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(5 * MINUTE)
  expect(mac.state()).toEqual({ status: 'denied', left: 0 })
  expect(mac.files()).toEqual({ 'a.txt': 'one', 'b.txt': 'two' })
  mac.permission = 'granted'
  mac.sync?.kick()
  await world.pass(5_000)
  await web.sync()
  expect(mac.files()).toEqual({ 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three' })
  expect(inDrive()).toEqual(mac.files())
})

test('changes are heard of at once also after the browser had to be asked, though it tells nothing of a folder before that', async () => {
  const world = createFolderWorld()
  const mac = await world.computer('mac', { files: { 'a.txt': 'one' } })
  const heard = new Set<(records: unknown[]) => void>()
  vi.stubGlobal('FileSystemObserver', class {
    constructor(readonly tell: (records: unknown[]) => void) {}
    observe = async () => {
      if (mac.permission !== 'granted') throw new DOMException('Not now.', 'NotAllowedError')
      heard.add(this.tell)
    }
    disconnect = () => void heard.delete(this.tell)
  })
  const save = (path: string) => {
    mac.folder.write(path, 'new')
    for (const tell of heard) tell([{ type: 'appeared', relativePathComponents: [path] }])
  }
  mac.permission = 'prompt'
  mac.start()
  await world.pass(MINUTE)
  for (const path of ['b.txt', 'c.txt']) {
    mac.permission = 'granted'
    mac.sync?.kick()
    await world.pass(10_000)
    save(path)
    await world.pass(4_000)
    expect(mac.brought, path).toContain(path)
    expect(heard.size).toBe(1)
    // It is taken away again, as when a person does so in the browser.
    mac.permission = 'prompt'
    await world.pass(MINUTE)
    expect(mac.state()).toEqual({ status: 'denied', left: 0 })
    expect(heard.size).toBe(0)
  }
  mac.permission = 'granted'
  mac.sync?.kick()
  await world.pass(10_000)
  expect(heard.size).toBe(1)
  await world.stop(mac.sync!)
  expect(heard.size).toBe(0)
})

test.for<[string, 'gone' | 'other', (mac: FolderComputer) => () => void]>([
  ['cannot be read', 'gone', ({ folder }) => {
    folder.closed.add('')
    return () => void folder.closed.delete('')
  }],
  ['is another one', 'other', ({ folder }) => {
    const files = [...folder.files].filter(([path]) => path !== 'a.txt' && path !== 'b.txt')
    for (const [path] of files) folder.files.delete(path)
    folder.write('other.txt', 'of a stranger')
    return () => {
      folder.remove('other.txt')
      for (const [path, file] of files) folder.files.set(path, file)
    }
  }],
  ['has lost all its files at once', 'other', ({ folder }) => {
    const files = [...folder.files].filter(([path]) => !path.startsWith('.fkn-drive'))
    for (const [path] of files) folder.files.delete(path)
    return () => {
      for (const [path, file] of files) folder.files.set(path, file)
    }
  }],
])('a folder that %s deletes nothing in Drive, and goes on by itself once it is back', async ([, status, away]) => {
  const all = { 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three', 'd.txt': 'four' }
  const { world, web, mac, inDrive } = await together(all)
  const back = away(mac)
  await world.pass(5 * MINUTE)
  await web.sync()
  expect(mac.state()?.status).toBe(status)
  expect(inDrive()).toEqual(all)
  back()
  mac.folder.write('e.txt', 'five')
  await world.pass(MINUTE)
  await web.sync()
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect(inDrive()).toEqual({ ...all, 'e.txt': 'five' })
})

test('nothing is decided without a connection, and all goes on once there is one', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one', 'b.txt': 'two' })
  mac.device.platform.signOut()
  mac.folder.remove('a.txt')
  await world.pass(MINUTE)
  expect(mac.state()?.status).toBe('away')
  await mac.device.platform.signIn('alice')
  await world.pass(MINUTE)
  await web.sync()
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect(inDrive()).toEqual({ 'b.txt': 'two' })
})

test('a file without room in Drive waits, others with bytes that Drive has come, and it follows once there is room', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'known' })
  const { usedBytes, limitBytes } = await mac.quota()
  await world.server.setQuotaLimit(usedBytes + 4 * 1_048_576 + 100)
  await mac.crash()
  mac.folder.write('big.txt', 'x'.repeat(200))
  mac.folder.write('copy.txt', 'known')
  await world.pass(5 * MINUTE)
  await web.sync()
  expect(mac.state()).toEqual({ status: 'full', left: 1, skipped: { 'big.txt': 'failed' } })
  expect(inDrive()).toEqual({ 'a.txt': 'known', 'copy.txt': 'known' })
  await world.server.setQuotaLimit(limitBytes)
  await world.pass(15 * MINUTE)
  await web.sync()
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect(Object.keys(inDrive())).toEqual(['a.txt', 'big.txt', 'copy.txt'])
})

test('a file that cannot be stored holds up no other, and is tried less and less often', async () => {
  const { world, web, mac, inDrive } = await together()
  const tries: number[] = []
  storing(mac, store => async (file, options) => {
    if (!(file instanceof File) || file.name !== 'bad.txt') return store(file, options)
    tries.push(world.server.time())
    throw platformError('unavailable', 'It breaks off.')
  })
  mac.folder.write('bad.txt', 'bad')
  mac.folder.write('good.txt', 'good')
  await world.pass(60 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'good.txt': 'good' })
  expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'bad.txt': 'failed' } })
  const waits = tries.slice(1).map((at, index) => Math.round((at - (tries[index] ?? 0)) / 1000))
  expect(waits.slice(0, 6)).toEqual([10, 20, 40, 80, 160, 320])
  expect(waits.slice(6).every(wait => wait >= 600)).toBe(true)
  // Somebody who looks at it again does not wait for that.
  mac.device.wraps.clear()
  mac.sync?.kick()
  await world.pass(5_000)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('once the uploads of an hour are used up the rest waits, while files of Drive still come', async () => {
  const { world, web, mac, inDrive } = await together()
  let isOut = true
  let tries = 0
  storing(mac, store => async (...args) => {
    tries++
    if (isOut) throw platformError('rate', 'Too many this hour.')
    return store(...args)
  })
  for (let at = 0; at < 20; at++) mac.folder.write(`${at}.txt`, `file ${at}`)
  web.put('new.txt', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(4 * MINUTE)
  expect(mac.files()['new.txt']).toBe('of Drive')
  expect(tries).toBeLessThanOrEqual(4)
  isOut = false
  await world.pass(10 * MINUTE)
  await web.sync()
  expect(Object.keys(inDrive())).toHaveLength(21)
})

test('a file whose bytes cannot be read is not tried again and again, and holds up no other', async () => {
  const { world, web, mac, inDrive } = await together({}, { 'a.txt': 'of Drive' })
  let tries = 0
  const { hash } = mac.media
  mac.media.hash = async file => {
    if (file instanceof File && file.name === 'locked.txt') {
      tries++
      throw new TypeError('network error')
    }
    return hash(file)
  }
  // It has to be hashed first, since Drive has another one of that name and size.
  web.put('locked.txt', '12345')
  mac.folder.write('locked.txt', '54321')
  await web.device.library.commit([])
  await mac.device.library.sync()
  mac.folder.write('b.txt', 'two')
  await world.pass(10 * MINUTE)
  await web.sync()
  expect(inDrive()).toMatchObject({ 'a.txt': 'of Drive', 'b.txt': 'two', 'locked.txt': '12345' })
  expect(mac.files()['locked.txt']).toBe('54321')
  expect(tries).toBeLessThanOrEqual(8)
  expect(mac.state()).toEqual({ status: 'working', left: 1, skipped: { 'locked.txt': 'closed' } })
})

test('a folder that holds what Drive leaves alone stays on the disk when Drive has it no more, and that is all right', async () => {
  const { world, web, mac } = await together({ 'code/main.ts': 'code', 'code/.git/config': 'git' })
  web.trash('code')
  await web.device.library.commit([])
  await mac.device.library.sync()
  await world.pass(30 * MINUTE)
  expect(mac.files()).toEqual({})
  expect([...mac.folder.files.keys()]).toContain('code/.git/config')
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
})

test('a folder in which nothing happens costs Drive nothing', async () => {
  const { world, mac } = await together({ 'a.txt': 'one', 'trip/b.txt': 'two' })
  mac.asked.count = 0
  await world.pass(60 * MINUTE)
  expect(mac.asked.count).toBe(0)
  mac.folder.write('c.txt', 'three')
  await world.pass(MINUTE)
  expect(mac.asked.count).toBeGreaterThan(0)
})

test('while this device keeps nothing for Drive nothing goes on, and what was agreed is kept as soon as it does', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one' })
  const { save } = mac
  mac.save = () => Promise.reject(new Error('no room on this device'))
  mac.folder.write('b.txt', 'two')
  await world.pass(MINUTE)
  mac.folder.write('c.txt', 'three')
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'one', 'b.txt': 'two' })
  expect(mac.state()?.status).toBe('working')
  expect([...mac.agreed.rows.keys()]).toEqual(['a.txt'])
  mac.save = save
  await world.pass(MINUTE)
  await web.sync()
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect([...mac.agreed.rows.keys()]).toEqual(['a.txt', 'b.txt', 'c.txt'])
  expect(inDrive()).toEqual({ 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three' })
})

test('a folder whose last change this device has not kept does not count as the same', async () => {
  const { world, mac } = await together({ 'a.txt': 'one' })
  const { save } = mac
  mac.save = () => Promise.reject(new Error('no room on this device'))
  mac.folder.write('a.txt', 'one')
  await world.pass(MINUTE)
  expect(mac.state()?.status).toBe('working')
  mac.save = save
  await world.pass(MINUTE)
  expect(mac.state()).toEqual({ status: 'same', left: 0 })
  expect(mac.agreed.rows.get('a.txt')?.modified).toBe(mac.folder.files.get('a.txt')?.modified)
})

test('small files come first', async () => {
  const world = createFolderWorld()
  const mac = await world.computer('mac', { files: { 'a.txt': 'x'.repeat(10_000), 'b.txt': 'x'.repeat(100), 'c.txt': 'x' } })
  const order: string[] = []
  storing(mac, store => (file, options) => {
    if (file instanceof File) order.push(file.name)
    return store(file, options)
  })
  mac.start()
  await world.pass(MINUTE)
  expect(order).toEqual(['c.txt', 'b.txt', 'a.txt'])
})

test('a file that takes long to store is stored once, however often the folder is looked at, and only then agreed on', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one' })
  const { promise: goesOn, resolve: goOn } = Promise.withResolvers<void>()
  let count = 0
  storing(mac, store => async (...args) => {
    count++
    await goesOn
    return store(...args)
  })
  const minutes = async (many: number) => {
    for (let round = 0; round < many * 12; round++) {
      await world.pass(5_000)
      await turns(20)
    }
  }
  const online = mac.offline()
  mac.folder.write('film.mov', 'film')
  await minutes(4)
  expect(count).toBe(1)
  goOn()
  await minutes(4)
  expect([mac.device.library.view().nodes.size, [...mac.agreed.rows.keys()]]).toEqual([2, ['a.txt']])
  online()
  await world.pass(MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'one', 'film.mov': 'film' })
  expect([count, [...mac.agreed.rows.keys()]]).toEqual([1, ['a.txt', 'film.mov']])
})

test('a file that is written while the folder is looked at is not taken for one that is gone', async () => {
  const world = createFolderWorld()
  const web = await world.page()
  const inDrive = () => world.inDrive(web.device.library)
  const { promise: goesOn, resolve: goOn } = Promise.withResolvers<void>()
  let cuts = -Infinity
  const mac = await world.computer('mac', { files: { 'a.txt': 'one' }, cutIn: async () => {
    // The first is when the look lists the folder, the second when it asks for the first file.
    if (++cuts !== 2) return
    goOn()
    await vi.waitUntil(() => mac.agreed.rows.has('new.txt'))
  } })
  mac.start()
  await world.pass(MINUTE)
  mac.device.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: async (...args) => {
    await goesOn
    return backend.open(...args)
  } }))
  const online = mac.offline()
  web.put('new.txt', 'of Drive')
  await web.device.library.commit([])
  await mac.device.library.sync()
  for (let round = 0; round < 60; round++) {
    if (round === 20) cuts = 0
    await world.pass(1_000)
    await turns(20)
  }
  await vi.waitUntil(() => mac.agreed.rows.has('new.txt'))
  online()
  await world.pass(MINUTE)
  await web.sync()
  expect(mac.files()).toEqual({ 'a.txt': 'one', 'new.txt': 'of Drive' })
  expect(web.view().nodes.size).toBe(2)
  expect(inDrive()).toEqual(mac.files())
})

test('the longer a look at the folder takes, the longer the next one waits', async () => {
  const world = createFolderWorld()
  let looked = 0
  const mac = await world.computer('mac', { files: { 'a.txt': 'one' }, cutIn: async () => {
    looked += 5_000
    await world.server.advance(5_000)
  } })
  mac.start()
  for (let round = 0; round < 60; round++) await world.pass(MINUTE)
  expect(looked).toBeGreaterThan(MINUTE)
  expect(looked).toBeLessThan(8 * MINUTE)
})

test('once it is closed nothing more happens, and what was on its way is dropped', async () => {
  const { world, web, mac, inDrive } = await together({ 'a.txt': 'one' })
  const before = world.server.objectUrls('alice')
  const { promise: isStoring, resolve: stores } = Promise.withResolvers<void>()
  const { promise: goesOn, resolve: goOn } = Promise.withResolvers<void>()
  storing(mac, store => async (...args) => {
    const stored = await store(...args)
    stores()
    await goesOn
    return stored
  })
  mac.folder.write('b.txt', 'two')
  const passing = world.pass(MINUTE)
  await isStoring
  const closing = mac.sync?.close()
  goOn()
  await Promise.all([closing, passing])
  mac.folder.write('c.txt', 'three')
  await world.pass(5 * MINUTE)
  await web.sync()
  expect(inDrive()).toEqual({ 'a.txt': 'one' })
  await web.device.pass()
  expect(world.server.objectUrls('alice')).toEqual(before)
})
