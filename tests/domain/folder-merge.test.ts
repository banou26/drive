// What happens to a file or a folder that one side or both have changed since they last agreed.
import type { Row, Seen, Step } from '../../src/domain/folder-agreed'
import type { Draft } from '../../src/domain/ops'
import type { Longest } from '../fake/disk'

import { describe, expect, test } from 'vite-plus/test'

import { mergeFolder } from '../../src/domain/folder-merge'
import { dirOf, dirsOf, nameOf } from '../../src/domain/folder-names'
import { isFile } from '../../src/domain/types'
import { newFile, newFolder } from '../../src/transfer/plan'
import { timed } from '../timed'
import { createWorld } from './folder-rig'

type Computer = ReturnType<ReturnType<typeof createWorld>['computer']>

const FILES = { 'Budget.xlsx': 'budget', 'Trip/plan.txt': 'plan', 'Trip/map.png': 'map' }

const kinds = (steps: readonly Step[]) => steps.map(step => step.do)

/** Drive with `files`, a person at its page and a computer that has all of them in its folder. */
const start = (files: Record<string, string> = FILES, options: { knowsCase?: boolean, longest?: Longest } = {}) => {
  const world = createWorld()
  const web = world.web()
  for (const [path, bytes] of Object.entries(files)) web.put(path, bytes)
  const mac = world.computer('mac00000', options)
  mac.settle()
  return {
    world,
    web,
    mac,
    /** Lets both agree again and answers what they hold, and what was done for it. */
    after: () => {
      const steps = mac.settle()
      web.sync()
      const { live, trash } = world.inDrive(web.view())
      return { disk: Object.fromEntries(mac.disk()), drive: Object.fromEntries(live), trash, did: kinds(steps) }
    },
  }
}

const both = (files: Record<string, string>) => ({ disk: files, drive: files })
const { 'Budget.xlsx': _budget, ...WITHOUT } = FILES

test('all of Drive is written into an empty folder', () => {
  const { mac, after } = start()
  expect(mac.dirs()).toEqual(['Trip'])
  expect(after()).toEqual({ ...both(FILES), trash: [], did: [] })
})

test('a folder that holds files brings them to Drive, and one that is there already is not brought twice', () => {
  const world = createWorld()
  const [web, mac] = [world.web(), world.computer('mac00000')]
  web.put('Trip/plan.txt', 'plan')
  mac.write('Trip/plan.txt', 'plan')
  mac.write('Trip/Old/notes.txt', 'notes')
  mac.write('Budget.xlsx', 'budget')
  mac.mkdir('Empty')
  mac.settle()
  web.sync()
  expect(Object.fromEntries(world.inDrive(web.view()).live)).toEqual({ 'Trip/plan.txt': 'plan', 'Trip/Old/notes.txt': 'notes', 'Budget.xlsx': 'budget' })
  expect(web.idAt('Empty')).toBeTruthy()
  expect(world.stored.size).toBe(3)
})

describe('one side only', () => {
  test('a new file of the folder goes to Drive, into the same folder', () => {
    const { mac, after } = start()
    mac.write('Trip/Photos/beach.jpg', 'beach')
    expect(after()).toMatchObject({ ...both({ ...FILES, 'Trip/Photos/beach.jpg': 'beach' }), did: ['make', 'make', 'take'].slice(1) })
  })

  test('a new file of Drive is written into the folder', () => {
    const { web, after } = start()
    web.put('Trip/Photos/beach.jpg', 'beach')
    expect(after()).toMatchObject(both({ ...FILES, 'Trip/Photos/beach.jpg': 'beach' }))
  })

  test('a changed file gives Drive the new version', () => {
    const { web, mac, after } = start()
    const id = web.idAt('Budget.xlsx')
    mac.write('Budget.xlsx', 'budget 2')
    expect(after()).toEqual({ ...both({ ...FILES, 'Budget.xlsx': 'budget 2' }), trash: [], did: ['replace'] })
    expect(web.idAt('Budget.xlsx')).toBe(id)
  })

  test('an older version in the place of a file, as from a backup, sends the newer one to the trash of Drive', () => {
    const { world, web, mac, after } = start()
    const pc = world.computer('pc000000')
    pc.settle()
    mac.place('Budget.xlsx', { bytes: 'budget of last week', modified: 1 })
    const files = { ...FILES, 'Budget.xlsx': 'budget of last week' }
    expect(after()).toEqual({ ...both(files), trash: ['budget'], did: ['replace'] })
    expect(kinds(pc.settle())).toEqual(['write'])
    expect(Object.fromEntries(pc.disk())).toEqual(files)
    const trashed = [...web.view().nodes.values()].find(node => node.trashedAt !== null)
    expect(trashed?.name).toBe('Budget.xlsx')
    web.restore(trashed!.id)
    expect(after()).toEqual({ ...both({ ...files, 'Budget (2).xlsx': 'budget' }), trash: [], did: ['write'] })
  })

  test('a file that Drive has another version of gets that', () => {
    const { web, after } = start()
    web.edit('Budget.xlsx', 'budget 2')
    expect(after()).toEqual({ ...both({ ...FILES, 'Budget.xlsx': 'budget 2' }), trash: [], did: ['write'] })
  })

  test('a file that is gone from the folder goes to the trash of Drive', () => {
    const { mac, after } = start()
    mac.remove('Budget.xlsx')
    expect(after()).toEqual({ ...both(WITHOUT), trash: ['budget'], did: ['trash'] })
  })

  test.for(['in the trash', 'deleted for good'])('a file that is %s leaves the folder', how => {
    const { web, after } = start()
    const id = web.trash('Budget.xlsx')
    if (how === 'deleted for good') web.deleteForGood(id)
    expect(after()).toMatchObject({ ...both(WITHOUT), did: ['drop'] })
  })

  test('a file that Drive does not know, though nobody deleted it, stays', () => {
    const { world, mac } = start()
    const stranger = world.member('other000')
    expect(stranger.view().nodes.size).toBe(0)
    mac.agreed.rows.set('Budget.xlsx', { ...mac.agreed.rows.get('Budget.xlsx')!, node: 'never-heard-of' })
    expect(kinds(mac.settle())).not.toContain('drop')
    expect(mac.disk().get('Budget.xlsx')).toBe('budget')
  })

  test('a renamed file is renamed in Drive, and nothing is stored again', () => {
    const { world, web, mac, after } = start()
    const [id, count] = [web.idAt('Budget.xlsx'), world.stored.size]
    mac.rename('Budget.xlsx', 'Trip/Costs.xlsx')
    expect(after()).toEqual({ ...both({ ...WITHOUT, 'Trip/Costs.xlsx': 'budget' }), trash: [], did: ['rename'] })
    expect([web.idAt('Trip/Costs.xlsx'), world.stored.size]).toEqual([id, count])
  })

  test('a file that Drive has elsewhere now moves in the folder', () => {
    const { web, after } = start()
    web.rename('Budget.xlsx', 'Costs.xlsx')
    web.move('Costs.xlsx', 'Trip/Money')
    expect(after()).toMatchObject({ ...both({ ...WITHOUT, 'Trip/Money/Costs.xlsx': 'budget' }), did: expect.not.arrayContaining(['write', 'drop']) })
  })

  test('a file that was only touched changes nothing', () => {
    const { world, mac, after } = start()
    const count = world.stored.size
    mac.write('Budget.xlsx', 'budget')
    expect(after()).toEqual({ ...both(FILES), trash: [], did: ['note'] })
    expect(world.stored.size).toBe(count)
  })
})

describe('both sides', () => {
  const CONFLICT = 'Budget (conflict 2026-12-24).xlsx'

  test('a file changed on both is kept twice, and that of Drive keeps the name', () => {
    const { web, mac, after } = start()
    web.edit('Budget.xlsx', 'theirs')
    mac.write('Budget.xlsx', 'mine')
    expect(after()).toMatchObject(both({ ...FILES, 'Budget.xlsx': 'theirs', [CONFLICT]: 'mine' }))
  })

  test('a file changed alike on both is one', () => {
    const { web, mac, after } = start()
    web.edit('Budget.xlsx', 'same')
    mac.write('Budget.xlsx', 'same')
    expect(after()).toEqual({ ...both({ ...FILES, 'Budget.xlsx': 'same' }), trash: [], did: ['note'] })
  })

  test('a file that is gone here and changed there comes back', () => {
    const { web, mac, after } = start()
    web.edit('Budget.xlsx', 'budget 2')
    mac.remove('Budget.xlsx')
    expect(after()).toMatchObject({ ...both({ ...FILES, 'Budget.xlsx': 'budget 2' }), trash: [] })
  })

  test.for(['in the trash', 'deleted for good'])('a file changed here and %s there stays, as a new one', how => {
    const { web, mac, after } = start()
    const id = web.trash('Budget.xlsx')
    if (how === 'deleted for good') web.deleteForGood(id)
    mac.write('Budget.xlsx', 'budget 2')
    expect(after()).toMatchObject({ ...both({ ...FILES, 'Budget.xlsx': 'budget 2' }), did: ['forget', 'take'] })
    expect(web.idAt('Budget.xlsx')).not.toBe(id)
  })

  test('a file moved on both goes where Drive has it', () => {
    const { web, mac, after } = start()
    web.move('Budget.xlsx', 'Trip')
    mac.rename('Budget.xlsx', 'Costs.xlsx')
    expect(after()).toMatchObject(both({ ...WITHOUT, 'Trip/Budget.xlsx': 'budget' }))
  })

  test('a file moved here and changed there is both', () => {
    const { web, mac, after } = start()
    web.edit('Budget.xlsx', 'budget 2')
    mac.rename('Budget.xlsx', 'Trip/Costs.xlsx')
    expect(after()).toMatchObject({ ...both({ ...WITHOUT, 'Trip/Costs.xlsx': 'budget 2' }), trash: [] })
  })

  test('a file changed here and moved there is both', () => {
    const { web, mac, after } = start()
    web.move('Budget.xlsx', 'Trip')
    mac.write('Budget.xlsx', 'budget 2')
    expect(after()).toMatchObject({ ...both({ ...WITHOUT, 'Trip/Budget.xlsx': 'budget 2' }), trash: [] })
  })

  test('a new file on each side with one name: both are kept', () => {
    const { web, mac, after } = start()
    web.put('notes.txt', 'theirs')
    mac.write('notes.txt', 'mine')
    expect(after()).toMatchObject(both({ ...FILES, 'notes.txt': 'theirs', 'notes (conflict 2026-12-24).txt': 'mine' }))
  })

  /** Two computers change one file at the same moment, and that of the second counts in Drive. */
  const atOnce = () => {
    const { world, ...rest } = start()
    const { mac } = rest
    const pc = world.computer('pc000000')
    pc.settle()
    mac.write('Budget.xlsx', 'from the mac')
    pc.write('Budget.xlsx', 'from the pc')
    mac.plan()
    pc.plan()
    const [[one], [other]] = [mac.plan().steps, pc.plan().steps]
    const [held, theirs] = [mac.stores(one!), pc.stores(other!)]
    // Neither has heard of the other when it looks for the last time, right before it says what it has.
    const drafts = { mac: mac.view(), pc: pc.view() }
    expect(drafts.mac.nodes.size).toBe(drafts.pc.nodes.size)
    expect(mac.run(one!, held)).toBe(true)
    pc.runUnaware(other!, theirs)
    pc.settle()
    return { ...rest, pc }
  }

  test('two computers that change one file at the same moment keep both versions', () => {
    const { web, pc, after } = atOnce()
    const result = after()
    expect(result).toMatchObject(both({ ...FILES, 'Budget.xlsx': 'from the pc', [CONFLICT]: 'from the mac' }))
    pc.settle()
    expect(Object.fromEntries(pc.disk())).toEqual(result.disk)
    expect(web.idAt(CONFLICT)).toBeTruthy()
  })

  test('nor is the first of them lost when a person deletes the file, which is the second', () => {
    const { web, after } = atOnce()
    web.sync()
    web.trash('Budget.xlsx')
    expect(after()).toMatchObject({ ...both({ ...FILES, 'Budget.xlsx': 'from the mac' }), trash: ['from the pc'] })
  })
})

describe('folders', () => {
  test('a renamed folder is renamed in Drive as one, so its link and star stay', () => {
    const { world, web, mac, after } = start()
    const [id, count] = [web.idAt('Trip'), world.stored.size]
    mac.rename('Trip', 'Holiday')
    expect(after()).toEqual({ ...both({ 'Budget.xlsx': 'budget', 'Holiday/plan.txt': 'plan', 'Holiday/map.png': 'map' }), trash: [], did: ['renameDir'] })
    expect([web.idAt('Holiday'), world.stored.size]).toEqual([id, count])
  })

  /** What to do once `hashed` of the new files on the disk are hashed, and none of them is still moving. */
  const mergeWith = (mac: Computer, hashed: number) => {
    const files = new Map([...mac.files].map(([path, { bytes, modified }]) => [path, { size: bytes.length, modified }]))
    const known = new Set([...files.keys()].filter(path => !mac.agreed.rows.has(path)).slice(0, hashed))
    return mergeFolder(mac.view(), { files, dirs: new Set(mac.dirs()), closed: new Set() }, mac.agreed, {
      hashOf: path => (known.has(path) ? `sha of ${mac.files.get(path)?.bytes}` : undefined),
      isMoving: () => false,
      isDeleted: () => false,
      day: '2026-12-24',
    })
  }

  test('however many of its files are hashed by then, a renamed folder is never taken for a new one', () => {
    const { mac } = start({ 'a.txt': 'a', ...Object.fromEntries(Array.from({ length: 10 }, (_, at) => [`reel/${at % 3}/${at}.raw`, `picture ${at}`])) })
    mac.rename('reel', 'film')
    // Two were changed since.
    for (const name of ['0/0.raw', '1/1.raw']) mac.write(`film/${name}`, 'another picture')
    const did = Array.from({ length: 11 }, (_, hashed) => mergeWith(mac, hashed).steps.map(step => `${step.do} ${'path' in step ? step.path : step.row.path}`).join())
    expect(did.slice(0, 5)).toEqual(['', '', '', '', ''])
    expect(new Set(did.slice(7))).toEqual(new Set(['renameDir film']))
    expect(did.filter(each => each !== '' && each !== 'renameDir film')).toEqual([])
  })

  test('a new folder does not wait for one file in it that cannot be hashed', () => {
    const { mac } = start({ 'a.txt': 'one', 'b.txt': 'other' })
    mac.remove('a.txt')
    for (const [name, bytes] of Object.entries({ 'locked.db': 'two', 'c.txt': 'c', 'd.txt': 'dd', 'e.txt': 'eeee', 'f.txt': 'ffffff' })) mac.write(`new/${name}`, bytes)
    const { steps, toHash } = mergeWith(mac, 0)
    expect([kinds(steps), toHash]).toEqual([['make'], ['new/locked.db']])
  })

  test.for([
    ['files of one size, each with another name', 4000, (at: number) => [`reel/${at}.raw`, `reel/trip ${at}.raw`, `picture ${String(at).padStart(5, '0')}`]],
    ['files with nothing in them, in a renamed folder', 4000, (at: number) => [`code/${at % 50}/${at}/init.py`, `src/${at % 50}/${at}/init.py`, '']],
    ['folders, each with another name', 8000, (at: number) => [`music/${at}/song.mp3`, `music/album ${at}/song.mp3`, `song ${'x'.repeat(at)}`]],
  ] satisfies [string, number, (at: number) => [string, string, string]][])('thousands of %s are found again at once, before they are hashed and after', async ([, count, make]) => {
    const me = createWorld().member('mac00000')
    const [folders, rows, files] = [new Map<string, string>(), new Map<string, Row>(), new Map<string, Seen & { bytes: string }>()]
    const drafts: Draft[] = []
    const folder = (path: string): string | null => {
      if (path === '') return null
      const id = folders.get(path) ?? `folder ${path}`
      if (!folders.has(path)) drafts.push(...newFolder(id, nameOf(path), folder(dirOf(path)), 1))
      folders.set(path, id)
      return id
    }
    for (let at = 0; at < count; at++) {
      const [was, path, bytes] = make(at)
      const { contentId, drafts: held } = me.content(bytes, `content ${at}`)
      drafts.push(...held, ...newFile({ id: `file ${at}`, contentId, name: nameOf(was), parentId: folder(dirOf(was)), modifiedAt: 1, addedAt: 1 }))
      rows.set(was, { path: was, node: `file ${at}`, content: contentId, size: bytes.length, modified: at })
      files.set(path, { size: bytes.length, modified: at, bytes })
    }
    me.commit(drafts)
    for (const isHashed of [false, true]) {
      const { answer: { steps, toHash }, ms } = await timed(() => mergeFolder(me.view(), { files, dirs: new Set([...files.keys()].flatMap(dirsOf)), closed: new Set() }, { rows, dirs: folders }, {
        hashOf: path => (isHashed ? `sha of ${files.get(path)?.bytes}` : undefined),
        isMoving: () => false,
        isDeleted: () => false,
        day: '2026-12-24',
      }))
      expect(isHashed ? new Set(kinds(steps)).size : toHash.length).toBe(isHashed ? 1 : count)
      expect(kinds(steps).every(kind => kind.startsWith('rename'))).toBe(true)
      // It takes a tenth of a second. With each compared with all others it takes ten, and the page stands still meanwhile.
      expect(ms).toBeLessThan(2_500)
    }
  })

  test('a folder that moved into a new one takes all with it', () => {
    const { web, mac, after } = start()
    const id = web.idAt('Trip')
    mac.rename('Trip', 'Old/2025/Trip')
    expect(after()).toMatchObject({ ...both({ 'Budget.xlsx': 'budget', 'Old/2025/Trip/plan.txt': 'plan', 'Old/2025/Trip/map.png': 'map' }), did: ['make', 'make', 'renameDir'] })
    expect(web.idAt('Old/2025/Trip')).toBe(id)
  })

  test('a folder deleted here goes to the trash as one', () => {
    const { web, mac, after } = start()
    const id = web.idAt('Trip')
    mac.remove('Trip')
    expect(after()).toMatchObject({ ...both({ 'Budget.xlsx': 'budget' }), did: ['trashDir'] })
    expect(web.view().nodes.get(id)?.trashedAt).not.toBeNull()
    expect([...web.view().nodes.values()].filter(node => isFile(node) && node.trashedAt !== null)).toEqual([])
  })

  test('a folder deleted here in which Drive has a newer file comes back with that one', () => {
    const { web, mac, after } = start()
    web.edit('Trip/plan.txt', 'plan 2')
    mac.remove('Trip')
    expect(after()).toMatchObject({ ...both({ 'Budget.xlsx': 'budget', 'Trip/plan.txt': 'plan 2' }), trash: ['map'] })
  })

  test('a folder deleted in Drive leaves with its files, but for one that was changed here', () => {
    const { web, mac, after } = start()
    web.trash('Trip')
    mac.write('Trip/plan.txt', 'plan 2')
    expect(after()).toMatchObject(both({ 'Budget.xlsx': 'budget', 'Trip/plan.txt': 'plan 2' }))
    expect(mac.dirs()).toEqual(['Trip'])
  })

  test('a folder deleted in Drive is gone from the disk', () => {
    const { web, mac, after } = start({ ...FILES, 'Trip/Old/deep.txt': 'deep' })
    web.trash('Trip')
    expect(after()).toMatchObject(both({ 'Budget.xlsx': 'budget' }))
    expect(mac.dirs()).toEqual([])
  })

  test('a folder renamed in Drive is renamed on the disk, and nothing is written again', () => {
    const { web, mac, after } = start()
    web.rename('Trip', 'Holiday')
    expect(after()).toMatchObject({ ...both({ 'Budget.xlsx': 'budget', 'Holiday/plan.txt': 'plan', 'Holiday/map.png': 'map' }), did: expect.not.arrayContaining(['write', 'drop']) })
    expect(mac.dirs()).toEqual(['Holiday'])
  })

  test('a folder renamed on both sides has the name that Drive gave it', () => {
    const { web, mac, after } = start()
    web.rename('Trip', 'Holiday')
    mac.rename('Trip', 'Journey')
    expect(after()).toMatchObject(both({ 'Budget.xlsx': 'budget', 'Holiday/plan.txt': 'plan', 'Holiday/map.png': 'map' }))
    expect(mac.dirs()).toEqual(['Holiday'])
  })

  test('an empty folder is made, renamed and removed like any other', () => {
    const { web, mac, after } = start({ 'a.txt': 'a' })
    mac.mkdir('Empty')
    after()
    const id = web.idAt('Empty')
    mac.rename('Empty', 'Later')
    after()
    expect(web.idAt('Later')).toBe(id)
    mac.remove('Later')
    after()
    expect(web.view().nodes.get(id)?.trashedAt).not.toBeNull()
    web.folder('From Drive')
    after()
    expect(mac.dirs()).toEqual(['From Drive'])
  })

  test.for([
    ['is the same one when only the case of its name is another', 'EMPTY', true],
    ['is not a new one beside it that has files', 'New', false],
  ] as const)('an empty folder %s', ([, name, isSame]) => {
    const { web, mac, after } = start({ 'a.txt': 'a' })
    mac.mkdir('Empty')
    after()
    const id = web.idAt('Empty')
    mac.remove('Empty')
    mac.mkdir(name)
    if (isSame) mac.mkdir('Another')
    else mac.write('New/b.txt', 'b')
    after()
    expect(web.idAt(name) === id).toBe(isSame)
    expect(web.view().nodes.get(id)?.trashedAt === null).toBe(isSame)
  })

  test('two folders of one name in Drive are one on the disk, which is renamed and deleted as one', () => {
    const world = createWorld()
    const [web, phone] = [world.web(), world.web('phone000')]
    web.put('Trip/plan.txt', 'plan')
    phone.put('Trip/map.png', 'map')
    const mac = world.computer('mac00000')
    mac.settle()
    expect(Object.fromEntries(mac.disk())).toEqual({ 'Trip/plan.txt': 'plan', 'Trip/map.png': 'map' })
    mac.write('a.txt', 'a')
    mac.rename('Trip', 'Holiday')
    mac.settle()
    web.sync()
    expect([...web.view().nodes.values()].filter(node => !isFile(node)).map(node => node.name)).toEqual(['Holiday', 'Holiday'])
    mac.remove('Holiday')
    mac.settle()
    web.sync()
    expect([...world.inDrive(web.view()).live.keys()]).toEqual(['a.txt'])
  })
})

test.for([
  ['a folder', web => void web.put('Trip/old/c.txt', 'c'), { 'Trip/a.txt': 'a', 'Trip/old/b.txt': 'b', 'Trip/old/c.txt': 'c' }],
  ['a new file', web => void web.put('Trip/old', 'c'), { 'Trip/a.txt': 'a', 'Trip/old/b.txt': 'b', 'Trip/old (2)': 'c' }],
  ['a file that moves', web => web.rename('Trip/a.txt', 'old'), { 'Trip/old/b.txt': 'b', 'Trip/old (2)': 'a' }],
] satisfies [string, (web: ReturnType<typeof start>['web']) => void, Record<string, string>][])('two folders of Drive can be one on the disk, and what both have at one place takes turns there: a folder and %s', ([, change, files]) => {
  const { world, web, mac, after } = start({ 'Trip/a.txt': 'a' })
  const phone = world.web('phone000')
  phone.put('trip/old/b.txt', 'b')
  change(web)
  // As after a person has renamed the folder away and made one of its name in other letters.
  mac.agreed.dirs.set('trip', phone.idAt('trip'))
  mac.plan()
  expect(mac.plan().steps.filter(step => step.do === 'mkdir' || step.do === 'write' || step.do === 'move').flatMap(step => ('to' in step ? step.to : step.path).toLowerCase()).filter(path => path === 'trip/old')).toHaveLength(1)
  expect(after().disk).toEqual(files)
})

describe('names', () => {
  test('files of one name have a number on the disk, and keep it', () => {
    const world = createWorld()
    const [web, mac] = [world.web(), world.computer('mac00000')]
    web.put('a.txt', 'one')
    web.put('a.txt', 'two')
    web.put('A.txt', 'three')
    mac.settle()
    const disk = Object.fromEntries(mac.disk())
    expect(Object.keys(disk).sort()).toHaveLength(3)
    expect(new Set(Object.values(disk))).toEqual(new Set(['one', 'two', 'three']))
    expect(Object.keys(disk).map(name => name.toLowerCase()).sort()).toEqual(['a (2).txt', 'a (3).txt', 'a.txt'])
    web.trash('a.txt')
    const steps = mac.settle()
    expect(kinds(steps).filter(kind => kind === 'write')).toEqual([])
    expect(mac.disk().size).toBe(2)
  })

  test('a name that a disk does not take keeps its own in Drive, also when the file moves', () => {
    const { web, mac, after } = start({ 'What: a day?.txt': 'day' })
    expect([...mac.disk().keys()]).toEqual(['What_ a day_.txt'])
    mac.rename('What_ a day_.txt', 'Old/What_ a day_.txt')
    after()
    expect([...web.view().nodes.values()].map(node => node.name).sort()).toEqual(['Old', 'What: a day?.txt'])
  })

  test.for([
    ['a character of 3 bytes', '字'.repeat(90)],
    ['a letter and its accent apart, which Drive writes as one', 'e\u0301'.repeat(125)],
  ])('a name of %s that is too long for some disks stays where a person has given it, and is cut on others', ([, long]) => {
    const { world, web, mac } = start({})
    mac.write(`${long}/${long}.txt`, 'mine')
    expect(kinds(mac.settle())).toEqual(['make', 'take'])
    expect([...mac.disk().keys()]).toEqual([`${long}/${long}.txt`])
    web.sync()
    expect([...web.view().nodes.values()].map(node => node.name).sort()).toEqual([long, `${long}.txt`].map(name => name!.normalize('NFC')))
    const pc = world.computer('pc000000')
    expect(kinds(pc.settle()).sort()).toEqual(['mkdir', 'write'])
    for (const name of [...pc.disk().keys()].flatMap(path => path.split('/'))) expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(240)
    expect(kinds(mac.settle())).toEqual([])
  })

  test.for(['one', 'two'])('of two files that Drive calls the same a folder that has one gets the other one (%s)', mine => {
    const world = createWorld()
    const [web, mac] = [world.web(), world.computer('mac00000')]
    web.put('a.txt', 'one')
    web.put('a.txt', 'two')
    mac.write('a.txt', mine)
    mac.settle()
    expect(Object.fromEntries(mac.disk())).toEqual({ 'a.txt': mine, 'a (2).txt': mine === 'one' ? 'two' : 'one' })
    web.sync()
    expect(web.view().nodes.size).toBe(2)
  })

  test('a file that was copied here to where Drive has moved it is that file', () => {
    const { web, mac, after } = start({ 'in/a.txt': 'one', 'out/b.txt': 'two' })
    web.move('in/a.txt', 'out')
    mac.write('out/a.txt', 'one')
    expect(mac.plan().steps, 'while it may still be written').toEqual([])
    expect(kinds(mac.plan().steps)).toEqual(['drop'])
    expect(after()).toEqual({ ...both({ 'out/a.txt': 'one', 'out/b.txt': 'two' }), trash: [], did: ['drop', 'note'] })
    expect(web.view().contents.size).toBe(2)
  })

  test('a file that changes here while Drive has a second one like it leaves that one as it was', () => {
    const { web, mac, after } = start({ 'a.txt': 'one' })
    web.put('a.txt', 'one')
    mac.write('a.txt', 'changed')
    const { disk, drive, trash } = after()
    expect(disk).toEqual({ 'a.txt': 'changed', 'a (2).txt': 'one' })
    expect([Object.values(drive).sort(), trash]).toEqual([['changed', 'one'], []])
  })

  test('a file that is saved again at its old place, and that Drive has twice, does not wait for ever', () => {
    const { web, mac } = start({ 'in/a.txt': 'one' })
    web.put('in/a.txt', 'one')
    mac.settle()
    web.move('in', 'work')
    for (let round = 0; round < 10 && !mac.disk().has('work/in/a.txt'); round++) {
      // It moves sooner than the bytes of the other one come.
      for (const step of mac.plan().steps) if (step.do !== 'write') mac.run(step)
    }
    mac.write('in/a.txt', 'one')
    mac.settle()
    expect([...mac.disk().keys()].every(path => path.startsWith('work/in/'))).toBe(true)
  })

  test('two files with the same bytes that swap their names in Drive do so on the disk too', () => {
    const { web, after } = start({ 'a.txt': 'same', 'b.txt': 'same' })
    web.rename('a.txt', 'x.txt')
    web.rename('b.txt', 'a.txt')
    web.rename('x.txt', 'b.txt')
    expect(after()).toMatchObject({ ...both({ 'a.txt': 'same', 'b.txt': 'same' }), did: ['move', 'move', 'move'] })
  })

  test('a new file is not the one of Drive whose own name looks like its number, though it holds the same', () => {
    const { mac, web, after } = start({})
    mac.write('a.txt', 'same')
    mac.plan()
    web.put('a (2).txt', 'same')
    expect(after()).toMatchObject({ ...both({ 'a (2).txt': 'same', 'a.txt': 'same' }), did: ['take', 'write'] })
  })

  test('of two new files that hold the same only one is the file that Drive has', () => {
    const { mac, web, after } = start({})
    web.put('a.txt', 'one')
    web.put('a.txt', 'two')
    mac.write('a (2).txt', 'two')
    mac.write('a.txt', 'two')
    expect(Object.values(after().disk).sort()).toEqual(['one', 'two', 'two'])
    expect(new Set([...mac.agreed.rows.values()].map(({ node }) => node)).size).toBe(3)
  })

  test('two versions that are kept beside others get names of their own, also where those have to be cut', () => {
    const [one, two] = ['1', '2'].map(end => `${'n'.repeat(235)}${end}.txt`) as [string, string]
    const { mac, web, after } = start({ [one]: 'one', [two]: 'two' })
    for (const path of [one, two]) {
      web.edit(path, `of Drive ${path.at(-5)}`)
      mac.write(path, `of the folder ${path.at(-5)}`)
    }
    const { disk, drive } = after()
    expect(Object.values(disk).sort()).toEqual(['of Drive 1', 'of Drive 2', 'of the folder 1', 'of the folder 2'])
    expect(drive).toEqual(disk)
  })

  test('a version that is kept beside another one gets no name that a file of Drive is about to have', () => {
    const { web, mac, after } = start({ 'a.txt': 'first' })
    web.edit('a.txt', 'second')
    web.put('a (conflict 2026-12-24).txt', 'third')
    mac.write('a.txt', 'mine')
    expect(after()).toMatchObject(both({ 'a.txt': 'second', 'a (conflict 2026-12-24).txt': 'third', 'a (conflict 2026-12-24) (2).txt': 'mine' }))
  })

  test('nor does a file that steps aside for another one', () => {
    const { web, after } = start({ 'a.txt': 'one', 'b.txt': 'two' })
    web.rename('a.txt', 'c.txt')
    web.rename('b.txt', 'a.txt')
    web.rename('c.txt', 'b.txt')
    web.put('a (2).txt', 'three')
    web.put('b (2).txt', 'four')
    expect(after()).toMatchObject(both({ 'a.txt': 'two', 'b.txt': 'one', 'a (2).txt': 'three', 'b (2).txt': 'four' }))
  })

  test('files that swap their names in Drive do so on the disk', () => {
    const { web, after } = start({ 'a.txt': 'one', 'b.txt': 'two', 'c.txt': 'three' })
    web.rename('a.txt', 'x.txt')
    web.rename('b.txt', 'a.txt')
    web.rename('c.txt', 'b.txt')
    web.rename('x.txt', 'c.txt')
    expect(after()).toMatchObject({ ...both({ 'a.txt': 'two', 'b.txt': 'three', 'c.txt': 'one' }), did: ['move', 'move', 'move', 'move'] })
  })

  test('only the case of a name changes: here Drive follows, there the disk keeps its own', () => {
    const { web, mac, after } = start({ 'notes.txt': 'n', 'trip/a.txt': 'a' })
    mac.rename('notes.txt', 'Notes.txt')
    mac.rename('trip', 'Trip')
    expect(after().drive).toEqual({ 'Notes.txt': 'n', 'Trip/a.txt': 'a' })
    web.rename('Notes.txt', 'NOTES.txt')
    web.rename('Trip', 'TRIP')
    expect(after()).toMatchObject({ disk: { 'Notes.txt': 'n', 'Trip/a.txt': 'a' }, did: [] })
  })

  test('a folder that is on both sides, spelled in another case, is one', () => {
    const world = createWorld()
    const [web, mac] = [world.web(), world.computer('mac00000')]
    web.put('Photos/a.jpg', 'a')
    mac.write('photos/b.jpg', 'b')
    mac.settle()
    web.sync()
    expect(Object.fromEntries(mac.disk())).toEqual({ 'photos/a.jpg': 'a', 'photos/b.jpg': 'b' })
    expect(Object.fromEntries(world.inDrive(web.view()).live)).toEqual({ 'Photos/a.jpg': 'a', 'Photos/b.jpg': 'b' })
  })

  test('a disk that knows case can hold two names that differ in it alone', () => {
    const { web, mac, after } = start({ 'a.txt': 'one' }, { knowsCase: true })
    mac.write('A.txt', 'two')
    expect(after().disk).toEqual({ 'a.txt': 'one', 'A.txt': 'two' })
    expect([...web.view().nodes.values()].map(({ name }) => name).sort()).toEqual(['A.txt', 'a.txt'])
    mac.write('Photos/x.txt', 'x')
    mac.write('photos/y.txt', 'y')
    expect(new Set(Object.values(after().disk))).toEqual(new Set(['one', 'two', 'x', 'y']))
  })

  test('a file has to make room for a folder of its name', () => {
    const { web, after } = start({ thing: 'file' })
    web.put('thing/inside.txt', 'inside')
    expect(after().disk).toEqual({ 'thing (2)': 'file', 'thing/inside.txt': 'inside' })
  })

  test('so does one for a folder that the disk has in another folder, whose name differs in case alone', () => {
    const { world, web, mac, after } = start({}, { knowsCase: true })
    mac.write('Trip/c', 'mine')
    mac.mkdir('trip/c')
    after()
    const [file, dir] = [mac.agreed.rows.get('Trip/c')!.node, mac.agreed.dirs.get('trip/c')!]
    for (const [id, name] of [['0', 'Trip'], ['z', 'trip']] as const) {
      web.commit([
        ...newFolder(id, name, null, 1),
        { e: 'folder', id: dir, g: 'parent', v: id },
        { e: 'file', id: file, g: 'parent', v: dir },
      ])
      expect(Object.values(after().disk), name).toEqual(['mine'])
      expect([...world.inDrive(web.view()).live.keys()].map(path => path.toLowerCase())).toEqual(['trip/c/c'])
    }
  })

  test('a file in the place of a folder that Drive has in another one now, under a name in other letters, comes to an end', () => {
    const { web, mac, after } = start({ 'trip/old/a.txt': 'a' })
    web.put('Trip/b.txt', 'b')
    web.move('trip/old', 'Trip')
    web.trash('trip')
    mac.rename('trip/old/a.txt', 'a.txt')
    mac.remove('trip')
    mac.rename('a.txt', 'trip')
    const { disk, drive } = after()
    expect(Object.values(disk).sort()).toEqual(['a', 'b'])
    expect(Object.values(drive).sort()).toEqual(['a', 'b'])
  })

  test('what is left alone in the folder and in Drive stays where it is', () => {
    const { web, mac, after } = start({ 'a.txt': 'a' })
    web.put('.env', 'secret')
    web.put('Docs/~$open.docx', 'lock')
    web.put('Docs/open.docx', 'doc')
    expect(after().disk).toEqual({ 'a.txt': 'a', 'Docs/open.docx': 'doc' })
    mac.remove('Docs')
    after()
    expect(web.view().nodes.get([...web.view().nodes.values()].find(node => node.name === 'Docs')!.id)?.trashedAt).not.toBeNull()
  })
})

describe('what cannot be seen', () => {
  test('a file that cannot be read is neither changed nor gone', () => {
    const { mac, after } = start()
    mac.unreadable.add('Budget.xlsx')
    expect(after().did).toEqual([])
    mac.unreadable.clear()
    expect(after().did).toEqual([])
  })

  test('what is in a folder that cannot be opened is not gone', () => {
    const { web, mac, after } = start()
    mac.closed.add('Trip')
    expect(after()).toMatchObject({ trash: [], did: [] })
    web.put('Trip/new.txt', 'new')
    expect(after().did).toEqual([])
    mac.closed.clear()
    expect(after()).toMatchObject(both({ ...FILES, 'Trip/new.txt': 'new' }))
  })

  const LONG = 'a plan with a long name.txt'
  test.for([
    ['a file in it', { 'a.txt': 'a', [`old/${LONG}`]: 'plan', 'old/2026/b': 'b' }, { file: 38, dir: 26 }],
    ['all of its files', { [LONG]: 'one', [`old/${LONG}`]: 'two' }, { file: 38, dir: 26 }],
    ['a folder in it', { 'a.txt': 'a', 'old/2026/b': 'b' }, { file: 32, dir: 20 }],
    ['all of its folders', { 'old/2026/b': 'b', 'old/c.txt': 'c' }, { file: 27, dir: 15 }],
  ] as const)('a folder with a new place, where %s cannot be opened any more, is the same one, and nothing in it is gone', ([, files, longest]) => {
    const at = (dir: string) => ({ ...Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`${dir}/${path}`, bytes])), 'c.txt': 'c' })
    for (const to of ['Trip to Lisbon', 'Archive/Trip']) {
      const { mac, web, after } = start(at('Trip'), { longest })
      const id = web.idAt('Trip')
      mac.rename('Trip', to)
      expect(after()).toMatchObject({ ...both(at(to)), trash: [] })
      expect(web.idAt(to)).toBe(id)
      mac.rename(to, 'Trip')
      expect(after()).toMatchObject({ ...both(at('Trip')), trash: [] })
    }
  })

  test('the same goes for a folder that all files are in', () => {
    const files = (dir: string) => Object.fromEntries([1, 2, 3, 4].map(count => [`${dir}/${count} ${LONG}`, `${count}`]))
    const { mac, after } = start(files('Trip'), { longest: { file: 38, dir: 26 } })
    mac.rename('Trip', 'Trip to Lisbon')
    mac.write('new.txt', 'new')
    expect(after()).toMatchObject({ ...both({ ...files('Trip to Lisbon'), 'new.txt': 'new' }), trash: [] })
  })

  test('nor is any while others in it are deleted, changed and new', () => {
    const { mac, after } = start({ 'Trip/a.txt': 'a', 'Trip/b.txt': 'b', 'Trip/plan.txt': 'plan', [`Trip/old/${LONG}`]: 'long' }, { longest: { file: 38, dir: 26 } })
    mac.rename('Trip', 'Trip to Lisbon')
    for (const name of ['a', 'b']) mac.remove(`Trip to Lisbon/${name}.txt`)
    mac.write('Trip to Lisbon/plan.txt', 'another plan')
    for (let count = 0; count < 9; count++) mac.write(`Trip to Lisbon/${count}.txt`, `new ${count}`)
    const { drive, trash } = after()
    expect(drive).toMatchObject({ [`Trip to Lisbon/old/${LONG}`]: 'long', 'Trip to Lisbon/plan.txt': 'another plan', 'Trip to Lisbon/8.txt': 'new 8' })
    expect(trash.sort()).toEqual(['a', 'b'])
  })

  test('a file is gone once a folder has its place, also one that cannot be opened', () => {
    const { mac, after } = start({ 'a.txt': 'a', 'b.txt': 'b' })
    mac.remove('a.txt')
    mac.mkdir('a.txt')
    mac.closed.add('a.txt')
    expect(after()).toMatchObject({ drive: { 'b.txt': 'b' }, trash: ['a'] })
  })

  test('one that is deleted is gone, though another of its name was never to be opened', () => {
    const { mac, after } = start({ [`code/lib/${LONG}`]: 'a', 'code/lib/b.txt': 'b', 'work/c.txt': 'c' }, { longest: { file: 40, dir: 28 } })
    mac.write(`work/another folder/lib/${LONG}`, 'x')
    mac.write('work/another long folder/lib/b.txt', 'y')
    mac.write('work/another long folder/of/lib/b.txt', 'z')
    expect(after().trash).toEqual([])
    mac.remove('code/lib')
    expect(after()).toMatchObject({ drive: { 'work/c.txt': 'c' }, trash: ['a', 'b'] })
  })

  test('a folder that is empty all at once is not the one from before', () => {
    const { mac } = start({ ...FILES, 'a.txt': 'a', 'b.txt': 'b' })
    for (const path of ['Trip', 'Budget.xlsx', 'a.txt', 'b.txt']) mac.remove(path)
    expect(mac.plan()).toMatchObject({ steps: [], isEmptied: false })
    expect(mac.plan()).toMatchObject({ steps: [], isEmptied: true })
  })

  test('of three files or fewer a person deletes all one by one', () => {
    const { mac, after } = start()
    for (const path of ['Trip', 'Budget.xlsx']) mac.remove(path)
    expect(after()).toMatchObject({ disk: {}, drive: {}, did: ['trashDir', 'trash'] })
  })

  test('nothing is done about a file that differs between two looks', () => {
    const { mac } = start()
    mac.write('Budget.xlsx', 'half')
    expect(mac.plan().steps).toEqual([])
    mac.write('Budget.xlsx', 'half and half')
    expect(mac.plan().steps).toEqual([])
    expect(kinds(mac.plan().steps)).toEqual(['replace'])
  })
})

test('a file whose bytes Drive has lost gets them from the folder again', () => {
  const { web, mac, after } = start()
  const node = web.view().nodes.get(web.idAt('Budget.xlsx'))
  if (!node || !isFile(node)) throw new Error('no file')
  web.commit([{ e: 'content', id: node.contentId, g: 'dead', v: true }])
  expect(after()).toMatchObject({ ...both(FILES), did: ['replace'] })
  expect(mac.settle()).toEqual([])
})

test('so does one that a computer has which was never like Drive', () => {
  const { world, web, mac } = start()
  const node = web.view().nodes.get(web.idAt('Budget.xlsx'))
  if (!node || !isFile(node)) throw new Error('no file')
  mac.remove('Budget.xlsx')
  web.commit([{ e: 'content', id: node.contentId, g: 'dead', v: true }])
  const pc = world.computer('pc000000')
  pc.write('Budget.xlsx', 'budget')
  expect(kinds(pc.settle()).sort()).toEqual(['mkdir', 'replace', 'write', 'write'])
  web.sync()
  expect(Object.fromEntries(world.inDrive(web.view()).live)).toEqual(FILES)
})

test('two computers that take the same files at the same moment end with one of each', () => {
  const world = createWorld()
  const [mac, pc, web] = [world.computer('mac00000'), world.computer('pc000000'), world.web()]
  const names = Array.from({ length: 12 }, (_, at) => `file ${at}.txt`)
  for (const each of [mac, pc]) for (const name of names) each.write(name, `bytes of ${name}`)
  mac.plan()
  pc.plan()
  const [mine, theirs] = [mac.plan().steps, pc.plan().steps]
  const held = [mine.map(step => mac.stores(step)), theirs.map(step => pc.stores(step))]
  mine.forEach((step, at) => mac.run(step, held[0]?.[at]))
  theirs.forEach((step, at) => pc.runUnaware(step, held[1]?.[at]))
  for (let round = 0; round < 3; round++) for (const each of [mac, pc]) each.settle()
  web.sync()
  const wanted = Object.fromEntries(names.map(name => [name, `bytes of ${name}`]))
  expect(Object.fromEntries(world.inDrive(web.view()).live)).toEqual(wanted)
  expect([mac, pc].map(each => Object.fromEntries(each.disk()))).toEqual([wanted, wanted])
  const [ours, others] = [mac, pc].map(each => Object.fromEntries([...each.agreed.rows.values()].map(({ path, node }) => [path, node])))
  expect(ours).toEqual(others)
})
