// An app hands a file over in pieces, for hours when it is large. Meanwhile the person may rename, move or delete the app's
// folder or take their yes back, and only what they allow may end up in their Drive, whole and where they expect it.
import type { HandedFile } from '../../src/transfer/save'

import { describe, expect, test, vi } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { hashFile } from '../../src/crypto/sha256'
import { fknCopy, linkedOf } from '../../src/domain/share-manifest'
import { pathOf } from '../../src/domain/tree'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { purge } from '../../src/transfer/purge'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { saveFile } from '../../src/transfer/save'
import { KEY } from '../library/helpers'
import { textAnonymously } from './share-rig'
import { dav, pathsOf, replicaOn, storageWorld } from './storage-rig'

const APP = { id: 'app1', name: 'Ripple' }
const PIECE = 8 * 1_048_576

type World = ReturnType<typeof storageWorld>
type Device = Awaited<ReturnType<World['device']>>

const handed = (path: string, bytes: string | Uint8Array, fields: Partial<HandedFile> = {}): HandedFile & { read: ReturnType<typeof vi.fn> } => {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  return { path, size: data.byteLength, modifiedAt: 5, read: vi.fn(async (start: number, end: number) => data.slice(start, end)), ...fields } as never
}

const allow = (d: Device, v: number | null = 1) => d.library.commit([{ e: 'app', id: APP.id, g: 'allow', v }])

const saved = (d: Device, file: HandedFile, { room = Infinity, ...options }: Partial<Parameters<typeof saveFile>[3]> & { room?: number } = {}) =>
  saveFile({ library: d.library, fkn: d.backends().get(FKN_BACKEND)!, room: async () => room }, APP, file, { now: () => 7, ...options })

const save = async (...args: Parameters<typeof saved>) => (await saved(...args))?.id ?? null

/** Where a node is, by the names on the way there. */
const whereIs = (d: Device, id: string | null) => (id === null ? null : pathOf(d.library.view(), id).map(node => node.name).join('/'))

const textOf = async (d: Device, id: string | null) => {
  const node = d.library.view().nodes.get(id ?? '')
  return node && d.read(node.name)
}

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  await allow(d)
  return { w, d }
}

/** The storage's `put`, with `meanwhile` run once the bytes are stored. */
const during = (d: Device, backendId: string, meanwhile: () => Promise<unknown>) => d.wraps.set(backendId, backend => ({
  ...backend,
  put: async (...args) => {
    const stored = await backend.put(...args)
    await meanwhile()
    return stored
  },
}))

describe('a file of an app', () => {
  test('goes to a folder of the app\'s own, made with it, and the next one goes there too', async () => {
    const { w, d } = await setup()
    const first = await save(d, handed('Sintel/Sintel.mkv', 'film', { type: 'video/x-matroska' }))
    const second = await save(d, handed('Sintel/Subs/en.srt', 'words'))
    const third = await save(d, handed('notes.txt', 'note'))
    expect([first, second, third].map(id => whereIs(d, id))).toEqual(['Ripple/Sintel/Sintel.mkv', 'Ripple/Sintel/Subs/en.srt', 'Ripple/notes.txt'])
    expect([...d.library.view().nodes.values()].filter(node => !isFile(node)).map(node => node.name).sort()).toEqual(['Ripple', 'Sintel', 'Subs'])
    expect(await textOf(d, first)).toBe('film')

    const other = await w.look()
    const node = other.view().nodes.get(first!)
    expect(node).toMatchObject({ createdAt: 7, modifiedAt: 5 })
    expect(other.view().contents.get(node && isFile(node) ? node.contentId : '')).toMatchObject({
      size: 4, mime: 'video/x-matroska', sha256: await hashFile(new Blob(['film'])),
    })
    expect(whereIs(d, d.library.view().apps.get(APP.id)?.folder ?? null)).toBe('Ripple')
  })

  test('comes with the first folder in its path, made or there already', async () => {
    const { d } = await setup()
    const first = (await saved(d, handed('Sintel/Subs/en.srt', 'words')))!
    expect(whereIs(d, first.folder)).toBe('Ripple/Sintel')
    expect(await saved(d, handed('Sintel/Subs/en.srt', 'words'))).toEqual(first)
    expect((await saved(d, handed('Sintel/a.txt', 'one')))!.folder).toBe(first.folder)
    expect((await saved(d, handed('notes.txt', 'note')))!.folder).toBe(null)
  })

  // An upload leaves these out without a word, and then the app would wait for one that never comes.
  test.for(['.DS_Store', 'Thumbs.db', 'desktop.ini'])('is saved though an upload leaves it out: %s', async name => {
    const { d } = await setup()
    expect(whereIs(d, await save(d, handed(`Sintel/${name}`, 'one')))).toBe(`Ripple/Sintel/${name}`)
  })

  test('is taken in pieces of at most 8 MiB, one after the other', async () => {
    const { d } = await setup()
    const bytes = new Uint8Array(2 * PIECE + 3).map((_, index) => index % 251)
    const file = handed('large.bin', bytes)
    const loaded: number[] = []
    const id = await save(d, file, { onProgress: at => loaded.push(at) })
    expect(file.read.mock.calls).toEqual([[0, PIECE], [PIECE, 2 * PIECE], [2 * PIECE, 2 * PIECE + 3]])
    expect(loaded.at(-1)).toBe(bytes.byteLength)
    const node = d.library.view().nodes.get(id!)
    expect(d.library.view().contents.get(node && isFile(node) ? node.contentId : '')?.sha256).toBe(await hashFile(new Blob([bytes])))
  })

  test('may be empty, and then nothing is read', async () => {
    const { d } = await setup()
    const file = handed('empty.txt', '')
    expect(whereIs(d, await save(d, file))).toBe('Ripple/empty.txt')
    expect(file.read).not.toHaveBeenCalled()
  })

  test.for([
    ['/a//b.txt', 'Ripple/a/b.txt'],
    ['../../b.txt', 'Ripple/b.txt'],
    ['./a/./b.txt', 'Ripple/a/b.txt'],
    [' a \u0007/ b.txt ', 'Ripple/a _/b.txt'],
    ['', 'Ripple/file'],
    ['..', 'Ripple/file'],
  ])('named %j goes to %s', async ([path, where]) => {
    const { d } = await setup()
    expect(whereIs(d, await save(d, handed(path!, 'one')))).toBe(where)
  })

  test('with a name that is too long is cut before its extension, and never taken for another one that begins alike', async () => {
    const { d } = await setup()
    const long = 'n'.repeat(240)
    const names = [`${long}.part1.of.many.rar`, `${long}.part2.of.many.rar`, `m${'\u{1F3AC}'.repeat(130)}`, 'n'.repeat(255)]
    const ids: Array<string | null> = []
    for (const name of names) ids.push(await save(d, handed(`${name}/${name}`, 'one')))
    expect(new Set(ids).size).toBe(names.length)
    const stored = ids.map(id => d.library.view().nodes.get(id!)!.name)
    expect(stored).toEqual([
      expect.stringMatching(/^n{240} \(f[0-9a-f]{7}\)\.rar$/),
      expect.stringMatching(/^n{240} \(f[0-9a-f]{7}\)\.rar$/),
      expect.stringMatching(/^m\u{1F3AC}{121} \(f[0-9a-f]{7}\)$/u),
      names[3],
    ])
    for (const [index, name] of names.entries()) expect(await save(d, handed(`${name}/${name}`, 'one'))).toBe(ids[index])
  })

  test('that is there already is not stored again, and one that changed is', async () => {
    const { w, d } = await setup()
    const id = await save(d, handed('a.txt', 'one'))
    const again = handed('a.txt', 'one')
    expect(await save(d, again)).toBe(id)
    expect(again.read).not.toHaveBeenCalled()
    expect(w.server.ownObjects('alice')).toHaveLength(1)
    for (const other of [handed('a.txt', 'two!'), handed('a.txt', 'two', { modifiedAt: 6 }), handed('b/a.txt', 'one')]) {
      expect(await save(d, other)).not.toBe(id)
    }
    expect(w.server.ownObjects('alice')).toHaveLength(4)
  })

  // The app may delete its own file once it is told that this one is saved.
  test.for([['is asked for', false], ['has its bytes stored', true]] as const)('that is of a save which is not stored itself yet is given back only once it is, when it %s', async ([, late]) => {
    const w = storageWorld()
    let full = false
    const d = await w.device({ files: files => ({ ...files, write: async (path, bytes) => {
      if (full) throw platformError('unavailable', 'Down')
      return files.write(path, bytes)
    } }) })
    await allow(d)
    const other = Promise.withResolvers<void>()
    const begin = () => {
      full = true
      void d.library.commit([
        { e: 'folder', id: 'own', g: 'born', v: 1 }, { e: 'folder', id: 'own', g: 'name', v: 'Ripple' }, { e: 'folder', id: 'own', g: 'parent', v: null },
        { e: 'app', id: APP.id, g: 'folder', v: 'own' },
        { e: 'content', id: 'c1', g: 'blob', v: { size: 3, mime: '', key: KEY, sha256 } }, { e: 'content', id: 'c1', g: 'replica', k: FKN_BACKEND, v: replica },
        { e: 'file', id: 'f1', g: 'born', v: 1 }, { e: 'file', id: 'f1', g: 'name', v: 'a.txt' }, { e: 'file', id: 'f1', g: 'parent', v: 'own' },
        { e: 'file', id: 'f1', g: 'body', v: { contentId: 'c1', modifiedAt: late ? 6 : 5 } },
      ]).then(other.resolve)
    }
    const { replica: { backendId: _, ...replica } } = await d.backends().get(FKN_BACKEND)!.put(new Blob(['one']), { key: KEY })
    const sha256 = await hashFile(new Blob(['one']))
    if (late) during(d, FKN_BACKEND, async () => begin())
    else begin()
    const told = vi.fn()
    const saving = saved(d, handed('a.txt', 'one')).then(told)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(told).not.toHaveBeenCalled()
    full = false
    await d.library.sync()
    await other.promise
    await saving
    expect(told).toHaveBeenCalledWith({ id: 'f1', folder: null })
  })

  test.for([
    ['has no copy left', []], ['has one only on storage that was removed', [{ g: 'replica', k: 'removed', v: { locator: 'a', encrypted: false, storedSize: 3 } }]],
  ] as const)('that %s is stored again', async ([, left]) => {
    const { d } = await setup()
    const id = await save(d, handed('a.txt', 'one'))
    const node = d.library.view().nodes.get(id!)
    const content = { e: 'content', id: node && isFile(node) ? node.contentId : '' } as const
    await d.library.commit([{ ...content, g: 'replica', k: FKN_BACKEND, v: null }, ...left.map(each => ({ ...content, ...each }))])
    const again = await save(d, handed('a.txt', 'one'))
    const stored = d.library.view().nodes.get(again!)
    expect(d.library.view().contents.get(stored && isFile(stored) ? stored.contentId : '')?.replicas.map(({ backendId }) => backendId)).toEqual([FKN_BACKEND])
  })

  test('that another device saved under another date is given back, and nothing is stored twice', async () => {
    const { w, d } = await setup()
    const first = await saved(d, handed('Sintel/a.txt', 'one'))
    expect(await saved(d, handed('Sintel/a.txt', 'one', { modifiedAt: 6 }))).toEqual(first)
    const away = await w.device()
    during(d, FKN_BACKEND, () => saved(away, handed('b.txt', 'two', { modifiedAt: 6 })))
    const second = await saved(d, handed('b.txt', 'two'))
    expect([...d.library.view().nodes.values()].filter(node => node.name === 'b.txt').map(node => node.id)).toEqual([second!.id])
    expect(w.server.ownObjects('alice')).toHaveLength(2)
  })

  test('that is in the trash is stored again', async () => {
    const { d } = await setup()
    const id = await save(d, handed('a.txt', 'one'))
    await d.library.commit([{ e: 'file', id: id!, g: 'trash', v: 9 }])
    const again = await save(d, handed('a.txt', 'one'))
    expect(again).not.toBe(id)
    expect(whereIs(d, again)).toBe('Ripple/a.txt')
  })
})

describe('the app\'s folder', () => {
  test('is followed to where the person moved it, under any name', async () => {
    const { d } = await setup()
    await save(d, handed('a.txt', 'one'))
    const own = d.library.view().apps.get(APP.id)!.folder!
    await d.library.commit([
      { e: 'folder', id: 'box', g: 'born', v: 1 }, { e: 'folder', id: 'box', g: 'name', v: 'Media' }, { e: 'folder', id: 'box', g: 'parent', v: null },
      { e: 'folder', id: own, g: 'name', v: 'Films' }, { e: 'folder', id: own, g: 'parent', v: 'box' },
    ])
    expect(whereIs(d, await save(d, handed('b.txt', 'two')))).toBe('Media/Films/b.txt')
  })

  test('is not one the person made under the app\'s name', async () => {
    const { d } = await setup()
    await d.library.commit([{ e: 'folder', id: 'mine', g: 'born', v: 1 }, { e: 'folder', id: 'mine', g: 'name', v: 'Ripple' }, { e: 'folder', id: 'mine', g: 'parent', v: null }])
    await save(d, handed('a.txt', 'one'))
    expect(d.library.view().apps.get(APP.id)?.folder).not.toBe('mine')
  })

  test.for(['trashed', 'deleted for good'])('is made anew once it is %s', async how => {
    const { d } = await setup()
    await save(d, handed('a.txt', 'one'))
    const own = d.library.view().apps.get(APP.id)!.folder!
    await d.library.commit([{ e: 'folder', id: own, g: 'trash', v: 9 }])
    if (how !== 'trashed') await purge(d.parts, [own])
    const id = await save(d, handed('b.txt', 'two'))
    expect(whereIs(d, id)).toBe('Ripple/b.txt')
    expect(d.library.view().apps.get(APP.id)?.folder).not.toBe(own)
    expect(d.library.view().nodes.get(id!)?.trashedAt).toBe(null)
    expect(whereIs(d, await save(d, handed('c.txt', 'three')))).toBe('Ripple/c.txt')
  })

  test('that goes to the trash while a file is stored does not take the file along', async () => {
    const { w, d } = await setup()
    const away = await w.device()
    await save(d, handed('a.txt', 'one'))
    await away.library.sync()
    const own = d.library.view().apps.get(APP.id)!.folder!
    during(d, FKN_BACKEND, () => away.library.commit([{ e: 'folder', id: own, g: 'trash', v: 9 }]))
    const id = await save(d, handed('b.txt', 'two'))
    expect(d.library.view().apps.get(APP.id)?.folder).not.toBe(own)
    expect([whereIs(d, id), await textOf(d, id)]).toEqual(['Ripple/b.txt', 'two'])
  })
})

describe('when the account has no uploads left this hour', () => {
  const HOUR = 60 * 60_000
  const setupUsedUp = async () => {
    const rig = await setup()
    await rig.w.server.advance(HOUR)
    await rig.w.server.setHourlyCreates(0)
    return rig
  }

  test('it waits, and begins again once there are some', async () => {
    const { w, d } = await setupUsedUp()
    const slept: number[] = []
    const id = await save(d, handed('a.txt', 'one'), { sleep: async ms => {
      slept.push(ms)
      if (slept.length === 3) await w.server.setHourlyCreates(10)
    } })
    expect(slept).toEqual([5 * 60_000, 5 * 60_000, 5 * 60_000])
    expect(await textOf(d, id)).toBe('one')
  })

  test('it can be stopped while it waits', async () => {
    const { d } = await setupUsedUp()
    const stop = new AbortController()
    const tried = vi.fn()
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => backend.put(...args).finally(tried) }))
    const saving = save(d, handed('a.txt', 'one'), { signal: stop.signal })
    await vi.waitFor(() => expect(tried).toHaveBeenCalled())
    stop.abort(new Error('enough'))
    await expect(saving).rejects.toThrow('enough')
    expect(tried).toHaveBeenCalledTimes(1)
  })

  test('it can be stopped just before it waits', async () => {
    const { d } = await setupUsedUp()
    const stop = new AbortController()
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: () => {
      stop.abort(new Error('enough'))
      return Promise.reject(platformError('rate', 'No uploads left'))
    } }))
    await expect(save(d, handed('a.txt', 'one'), { signal: stop.signal })).rejects.toThrow('enough')
  })

  test('it stores nothing for whoever signs in meanwhile', async () => {
    const { w, d } = await setupUsedUp()
    await expect(save(d, handed('a.txt', 'one'), { sleep: async () => {
      await d.platform.switchAccount('bob')
      d.library.close()
      await w.server.setHourlyCreates(10)
    } })).rejects.toThrow('The library is closed.')
    expect(w.server.ownObjects('bob')).toEqual([])
  })
})

describe('nothing is kept', () => {
  test('of an app that was never allowed, or not any more, and nothing is read', async () => {
    const w = storageWorld()
    const d = await w.device()
    const file = handed('a.txt', 'one')
    expect(await save(d, file)).toBe(null)
    await allow(d)
    await allow(d, null)
    expect(await save(d, file)).toBe(null)
    expect(file.read).not.toHaveBeenCalled()
    expect(d.library.view().nodes.size).toBe(0)
  })

  test('of a file that does not fit, and nothing is read, but one that is there is still answered', async () => {
    const { d } = await setup()
    const [small, large] = [handed('a.txt', 'one'), handed('b.txt', 'four')]
    // What is stored is 28 bytes longer.
    const id = await save(d, small, { room: 31 })
    await expect(save(d, large, { room: 31 })).rejects.toMatchObject({ code: 'quota' })
    expect(large.read).not.toHaveBeenCalled()
    expect(await save(d, small, { room: 0 })).toBe(id)
  })

  test('when the yes is taken back on another device while the file is stored', async () => {
    const { w, d } = await setup()
    const away = await w.device()
    during(d, FKN_BACKEND, () => allow(away, null))
    expect(await save(d, handed('a.txt', 'one'))).toBe(null)
    expect(w.server.ownObjects('alice')).toEqual([])
    expect(d.library.view().nodes.size).toBe(0)
  })

  test('when it is stopped, before and after the bytes are stored', async () => {
    const { w, d } = await setup()
    const early = new AbortController()
    const file = handed('a.txt', 'one', { read: async () => {
      early.abort()
      return new Uint8Array(3)
    } })
    await expect(save(d, file, { signal: early.signal })).rejects.toThrow()
    const late = new AbortController()
    during(d, FKN_BACKEND, async () => late.abort())
    await expect(save(d, handed('a.txt', 'one'), { signal: late.signal })).rejects.toThrow()
    expect(w.server.ownObjects('alice')).toEqual([])
    expect(d.library.view().nodes.size).toBe(0)
  })

  test.for<[string, (start: number) => Promise<unknown>, number?]>([
    ['a short piece', async () => new Uint8Array(2)],
    ['a long piece', async () => new Uint8Array(4)],
    ['no bytes', async () => 'one'],
    ['a refusal', () => Promise.reject(new Error('gone'))],
    ['pieces that are only right together', async start => new Uint8Array(start === 0 ? PIECE - 1 : 4), PIECE + 3],
  ])('when the app answers %s', async ([, read, size = 3]) => {
    const { w, d } = await setup()
    await expect(save(d, handed('a.txt', '', { size, read: read as HandedFile['read'] }))).rejects.toThrow()
    expect(w.server.ownObjects('alice')).toEqual([])
    expect(d.library.view().nodes.size).toBe(0)
  })
})

describe('when the person keeps files elsewhere', () => {
  const setupBox = async (mirror = false) => {
    const { w, d } = await setup()
    const box = await d.storage.add(dav('Nas', false))
    await d.storage.setPrimary(box)
    if (mirror) await d.storage.setFknMirror(true)
    return { w, d, box }
  }

  test('a file waits on FKN, and once Drive is open it goes there under its name and leaves FKN', async () => {
    const { w, d, box } = await setupBox()
    const id = await save(d, handed('Sintel/a.txt', 'one'))
    expect(pathsOf(w.storeOf(box))).toEqual([])
    expect(await textOf(d, id)).toBe('one')
    await d.pass()
    expect(pathsOf(w.storeOf(box))).toEqual(['Ripple/Sintel/a.txt'])
    expect(w.server.ownObjects('alice')).toEqual([])
    expect(await textOf(d, id)).toBe('one')
    expect(d.library.view().contents.size).toBe(1)
  })

  test('it stays on FKN while the other storage takes nothing', async () => {
    const { w, d, box } = await setupBox()
    d.wraps.set(box, backend => ({ ...backend, put: () => Promise.reject(platformError('unavailable', 'away')) }))
    const id = await save(d, handed('a.txt', 'one'))
    await d.pass()
    expect(w.server.ownObjects('alice')).toHaveLength(1)
    expect(await textOf(d, id)).toBe('one')
  })

  test('once it has left FKN, a copy the person asks for there stays', async () => {
    const { w, d } = await setupBox()
    const id = (await save(d, handed('a.txt', 'one')))!
    await d.pass()
    await createProviders(d.parts).set(id, FKN_BACKEND, true)
    await d.pass()
    expect(w.server.ownObjects('alice')).toHaveLength(1)
  })

  test('it stays on FKN while a link opens it, and leaves with that', async () => {
    const { w, d } = await setupBox()
    const id = (await save(d, handed('a.txt', 'one')))!
    await shareFile({ ...d.parts, now: w.server.time }, id)
    await d.pass()
    expect(w.server.ownObjects('alice')).toHaveLength(1)
    await stopSharing(d.parts, id)
    await d.pass()
    expect(w.server.ownObjects('alice')).toEqual([])
    expect(await textOf(d, id)).toBe('one')
  })

  test('it stays on FKN when another device makes a link that this one has not heard of', async () => {
    const { w, d } = await setupBox()
    const id = (await save(d, handed('a.txt', 'one')))!
    const away = await w.device()
    const parts = { ...away.parts, now: w.server.time }
    let sharing: Promise<void> | undefined
    // It is made once the copy is on the other storage, before this device looks what the others have done.
    d.wraps.set([...d.library.view().backends.keys()][0]!, backend => ({ ...backend, put: async (...args) => {
      const stored = await backend.put(...args)
      const { commit } = d.library
      d.library.commit = async drafts => {
        if (drafts.some(draft => draft.g === 'omit')) await (sharing ??= away.library.sync().then(() => shareFile(parts, id)))
        return commit(drafts)
      }
      return stored
    } }))
    await d.pass()
    await sharing
    const other = await w.device()
    const node = other.library.view().nodes.get(id)
    const copy = node && isFile(node) ? fknCopy(other.library.view(), linkedOf(node)) : null
    expect(await textAnonymously(w, copy!.locator, copy!.key)).toBe('one')
  })

  // Whoever does that may remove the other storage next, and with it the only copy left.
  test.for(['FKN', 'a storage without a copy'])('it stays on FKN when another device has made %s the default meanwhile', async which => {
    const { w, d } = await setupBox()
    const next = which === 'FKN' ? FKN_BACKEND : await d.storage.add(dav('New', false))
    if (next !== FKN_BACKEND) d.wraps.set(next, backend => ({ ...backend, put: () => Promise.reject(platformError('unavailable', 'away')) }))
    const id = (await save(d, handed('a.txt', 'one')))!
    const node = d.library.view().nodes.get(id)
    const copy = () => replicaOn(d.library, node && isFile(node) ? node.contentId : '', FKN_BACKEND)?.locator
    const before = copy()
    expect(before).toBeDefined()
    const away = await w.device()
    const { commit } = d.library
    d.library.commit = async drafts => {
      if (drafts.some(draft => draft.g === 'omit')) await away.storage.setPrimary(next)
      return commit(drafts)
    }
    await d.pass()
    expect(copy()).toBe(before)
  })

  test('it stays on FKN too when that keeps a copy of everything, also once it no longer does', async () => {
    const { w, d, box } = await setupBox(true)
    await save(d, handed('a.txt', 'one'))
    for (const mirror of [true, false]) {
      await d.storage.setFknMirror(mirror)
      await d.pass()
      expect([w.server.ownObjects('alice').length, pathsOf(w.storeOf(box)).length]).toEqual([1, 1])
    }
  })
})
