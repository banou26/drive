// A key handed out in a manifest cannot be taken back: ending a folder link deletes the manifest at once, then stores
// every copy it listed again under a fresh key, even when the tab that began it closes half way.
import type { Draft } from '../../src/domain/ops'
import type { Platform } from '../../src/platform/port'
import type { Parts } from '../../src/transfer/purge'

import { describe, expect, test } from 'vite-plus/test'

import { exposure } from '../../src/domain/share-manifest'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createShare, endShare, finishEnding, resumeEnding } from '../../src/transfer/collection-share'
import { purge } from '../../src/transfer/purge'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT, folder, gate, webLocks } from '../library/helpers'
import { manualPacks } from './photo-rig'
import { fknOf, manifestOf, openAnonymously, pairOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { storageWorld } from './storage-rig'

const FILES = ['f1', 'f2', 'f3', 'f4', 'f5']

const fiveFiles = async (more: readonly string[] = []) => {
  const w = storageWorld()
  const d = await w.device()
  await d.library.commit(folder('top', 'Five'))
  for (const id of [...FILES, ...more]) await d.addFile(id, `${id}.txt`, `text of ${id}`, [FKN_BACKEND], 'top')
  const shareId = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
  const old = new Map(FILES.map(id => [id, pairOf(d, `c-${id}`)!]))
  return { w, d, shareId, old }
}

describe('endShare', () => {
  test('the manifest and link pack go at once; then every old pair stops opening, every file still opens, and the share is dead', async () => {
    const w = storageWorld()
    const d = await w.device()
    await tripTree(d)
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const share = d.library.view().shares.get(id)!
    const old = [pairOf(d, 'c-a')!, pairOf(d, 'c-b')!]
    const atFirstPut: boolean[] = []
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      put: (...args) => {
        atFirstPut.push(w.server.state.objects.has(share.manifest.locator))
        return backend.put(...args)
      },
    }))
    const progress: number[][] = []
    await endShare(d.parts, id, (done, total) => progress.push([done, total]))
    expect(atFirstPut).toEqual([false, false])
    expect(progress).toEqual([[1, 2], [2, 2]])
    expect(await openAnonymously(w, share.manifest.locator, share.manifest.key)).toBe(null)
    for (const [locator, key] of old) expect(await openAnonymously(w, locator, key)).toBe(null)
    expect([pairOf(d, 'c-a')![0], pairOf(d, 'c-b')![0]]).not.toContain(old[0]![0])
    expect(await textAnonymously(w, ...pairOf(d, 'c-a')!)).toBe('aaa')
    expect([await d.read('a.txt'), await d.read('b.txt')]).toEqual(['aaa', 'bbb'])
    expect(d.library.view().shares.has(id)).toBe(false)
    expect(w.server.objectUrls(ACCOUNT).sort()).toEqual([fknOf(d, 'c-a')!.locator, fknOf(d, 'c-b')!.locator].sort())
  })

  test('the link pack goes with the manifest', async () => {
    const w = storageWorld()
    const d = await w.device()
    await tripTree(d)
    const packs = manualPacks(d)
    packs.add('c-a', Uint8Array.of(1, 2), '#000000')
    await packs.flush()
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const pack = d.library.view().shares.get(id)!.pack!
    expect(await openAnonymously(w, pack.locator, pack.key)).toEqual(Uint8Array.of(1, 2))
    await endShare(d.parts, id)
    expect(await openAnonymously(w, pack.locator, pack.key)).toBe(null)
  })

  test('each copy is stored again before the old one is removed', async () => {
    const w = storageWorld()
    const first = await w.device()
    await first.library.commit(folder('top', 'One'))
    await first.addFile('f1', 'f1.txt', 'one', [FKN_BACKEND], 'top')
    const id = await createShare(shareParts(w, first), { kind: 'folder', target: 'top' })
    const old = fknOf(first, 'c-f1')!
    let logs = 0
    let gated: ReturnType<typeof gate> | undefined
    const d = await w.device({
      files: (files: Platform['files']) => {
        gated = gate(files, 'write', path => path.startsWith('v2/log/') && ++logs === 2)
        return gated.files
      },
    })
    const ending = endShare(d.parts, id)
    await gated!.arrived
    expect(w.server.state.objects.has(old.locator)).toBe(true)
    expect(w.server.objectUrls(ACCOUNT)).toHaveLength(2)
    gated!.release()
    await ending
    expect(w.server.state.objects.has(old.locator)).toBe(false)
    expect(w.server.objectUrls(ACCOUNT)).toEqual([fknOf(d, 'c-f1')!.locator])
  })

  test('a tab that stops after two of five leaves the link ending, and another device finishes it', async () => {
    const { w, d, shareId, old } = await fiveFiles()
    await expect(endShare(d.parts, shareId, done => {
      if (done === 2) d.library.close()
    })).rejects.toThrow()
    const other = await w.device()
    expect(other.library.view().shares.get(shareId)?.ending).toBe(true)
    const stillOld = FILES.filter(id => fknOf(other, `c-${id}`)?.locator === old.get(id)![0])
    expect(stillOld.length).toBeGreaterThan(0)
    expect(stillOld.length).toBeLessThan(FILES.length)
    await resumeEnding(other.parts)
    await other.pass()
    expect(other.library.view().shares.has(shareId)).toBe(false)
    for (const id of FILES) {
      const [locator, key] = old.get(id)!
      expect(await openAnonymously(w, locator, key)).toBe(null)
      expect(fknOf(other, `c-${id}`)!.locator).not.toBe(locator)
      expect(await other.read(`${id}.txt`)).toBe(`text of ${id}`)
    }
  })

  // The second is one large file that breaks off, while the others would go through.
  test.for(['quota', 'unavailable'] as const)('a copy that cannot be stored again holds up no other, and goes with the next try: %s', async code => {
    const { w, d, shareId, old } = await fiveFiles()
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      put: (...args) => (++puts === 1 ? Promise.reject(platformError(code, 'No')) : backend.put(...args)),
    }))
    const opening = async () => {
      const texts = await Promise.all(FILES.map(id => textAnonymously(w, ...old.get(id)!)))
      return texts.filter(text => text !== null).length
    }
    await expect(endShare(d.parts, shareId)).rejects.toMatchObject({ code })
    expect([await opening(), puts, d.library.view().shares.get(shareId)?.ending]).toEqual([1, 5, true])
    await resumeEnding(d.parts)
    expect([await opening(), puts, d.library.view().shares.size]).toEqual([0, 6, 0])
  })

  /** The link of `fiveFiles` and one to a folder with a sixth file, both ending. */
  const twoEnding = async () => {
    const { w, d, shareId } = await fiveFiles()
    await d.library.commit(folder('other', 'Other'))
    await d.addFile('f6', 'f6.txt', 'six', [FKN_BACKEND], 'other')
    const other = await createShare(shareParts(w, d), { kind: 'folder', target: 'other' })
    await d.library.commit([shareId, other].map(id => ({ e: 'share', id, g: 'ending', v: true }) as const))
    return { d, other }
  }

  // What is stored after a sign-out would go to whoever signs in next.
  test('nothing more is stored once the session is closed', async () => {
    const { d } = await twoEnding()
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
      puts++
      d.library.close()
      return backend.put(...args)
    } }))
    await expect(resumeEnding(d.parts)).rejects.toThrow()
    expect(puts).toBeLessThanOrEqual(3)
  })

  // FKN answers this a moment before the app knows that somebody else is signed in.
  test('nor is the list of a new link once FKN refuses the copies of the one that is ending', async () => {
    const { w, d, shareId } = await fiveFiles()
    await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
    let lists = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (data, ...rest) => {
      if (!(data instanceof Blob)) return Promise.reject(platformError('account-changed', 'Another account is signed in.'))
      lists++
      return backend.put(data, ...rest)
    } }))
    await expect(createShare(shareParts(w, d), { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'account-changed' })
    expect(lists).toBe(0)
  })

  test('few copies are tried once FKN cannot be reached', async () => {
    const { d, shareId } = await fiveFiles(['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8'])
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: () => {
      puts++
      return Promise.reject(platformError('unavailable', 'Down'))
    } }))
    await expect(endShare(d.parts, shareId)).rejects.toMatchObject({ code: 'unavailable' })
    expect(puts).toBeLessThanOrEqual(6)
  })

  test.for(['not-found', 'quota', 'object-cap', 'rate'] as const)('a link that cannot be finished holds up no other: %s', async code => {
    const { d, other } = await twoEnding()
    const [first] = d.library.view().shares.keys()
    const stuck = new Set((first === other ? ['f6'] : FILES).map(id => fknOf(d, `c-${id}`)!.locator))
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      open: (replica, ...rest) => (stuck.has(replica.locator) ? Promise.reject(platformError(code, 'No')) : backend.open(replica, ...rest)),
    }))
    await resumeEnding(d.parts)
    expect([...d.library.view().shares.keys()]).toEqual([first])
  })

  // An account that holds the most files it can takes no new copy, and one of those that go makes room for the next.
  test('the copies that only go do so first, also on an account that can store no other', async () => {
    const w = storageWorld()
    const d = await w.device()
    const off = Array.from({ length: 12 }, (_, index) => `off${index}`)
    await d.library.commit(folder('top', 'Many'))
    for (const id of ['on', ...off]) await d.addFile(id, `${id}.txt`, `text of ${id}`, [FKN_BACKEND], 'top')
    await d.library.commit(off.map((id): Draft => ({ e: 'content', id: `c-${id}`, g: 'omit', k: FKN_BACKEND, v: true })))
    const shareId = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const files = (await manifestOf(w, d.library.view().shares.get(shareId)!))!.files
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: () => {
      puts++
      return Promise.reject(platformError('object-cap', 'No'))
    } }))
    await expect(endShare(d.parts, shareId)).rejects.toMatchObject({ code: 'object-cap' })
    const texts = await Promise.all(files.map(({ locator, key }) => textAnonymously(w, locator, key)))
    expect([texts.filter(text => text !== null), puts]).toEqual([['text of on'], 1])
  })

  // Each of the two devices still sees the link that the other one ends.
  test.for([
    ['a folder and a file', ['folder', 'f1']],
    ['two files of the same bytes', ['f1', 'twin']],
    ['two folders', ['folder', 'album']],
  ] as const)('the links to %s end on two devices at the same moment, and nothing opens what they opened', async ([, kinds]) => {
    const { w, d, shareId, old } = await fiveFiles()
    await d.library.commit([
      { e: 'file', id: 'twin', g: 'born', v: 1 },
      { e: 'file', id: 'twin', g: 'name', v: 'twin.txt' },
      { e: 'file', id: 'twin', g: 'parent', v: null },
      { e: 'file', id: 'twin', g: 'body', v: { contentId: 'c-f1', modifiedAt: 1 } },
      { e: 'album', id: 'best', g: 'info', v: { name: 'Best', createdAt: 1 } },
      { e: 'album', id: 'best', g: 'item', k: 'f1', v: 1 },
    ])
    const ends = new Map<string, (parts: Parts) => Promise<void>>()
    if (kinds.some(kind => kind === 'folder')) ends.set('folder', parts => endShare(parts, shareId))
    else await endShare(d.parts, shareId)
    const parts = shareParts(w, d)
    if (kinds.some(kind => kind === 'album')) {
      const album = await createShare(parts, { kind: 'album', target: 'best' })
      ends.set('album', each => endShare(each, album))
    }
    for (const id of kinds) {
      if (id === 'folder' || id === 'album') continue
      await shareFile(parts, id)
      ends.set(id, each => stopSharing(each, id))
    }
    const pair = pairOf(d, 'c-f1')!
    if (ends.has('folder')) expect(pair).toEqual(old.get('f1'))
    const away = await w.device()
    await Promise.all([d, away].map((device, index) => ends.get(kinds[index]!)!(device.parts)))
    await d.library.sync()
    expect(await openAnonymously(w, ...pair)).toBe(null)
    expect(await d.read('f1.txt')).toBe('text of f1')
    expect([...exposure(d.library.view())]).toEqual([])
  })

  describe('one link that ends and one to the same files that is made on another device', () => {
    /** `fiveFiles`, all of them in the album Best too and `f1` with a link of its own, on two devices that know of all that. */
    const twoDevices = async () => {
      const { w, d, shareId } = await fiveFiles()
      await d.library.commit([
        { e: 'album', id: 'best', g: 'info', v: { name: 'Best', createdAt: 1 } },
        ...FILES.map((k): Draft => ({ e: 'album', id: 'best', g: 'item', k, v: 1 })),
      ])
      const away = await w.device()
      const texts = async (id: string) => {
        await away.library.sync()
        const { files } = (await manifestOf(w, away.library.view().shares.get(id)!))!
        return new Set(await Promise.all(files.map(({ locator, key }) => textAnonymously(w, locator, key))))
      }
      return { w, d, away, shareId, texts, making: () => createShare(shareParts(w, away), { kind: 'album', target: 'best' }) }
    }
    const ALL = new Set(FILES.map(id => `text of ${id}`))

    test('leave it every file when it is made just after, before that device has heard of the end', async () => {
      const { d, shareId, texts, making } = await twoDevices()
      await endShare(d.parts, shareId)
      expect(await texts(await making())).toEqual(ALL)
    })

    test.for([
      ['just before, and the one that ends has not heard of it', false],
      ['while a copy is stored again for the one that ends', true],
    ] as const)('leave it every file when it is made %s', async ([, during]) => {
      const { w, d, shareId, texts, making } = await twoDevices()
      await endShare(d.parts, shareId)
      await shareFile(shareParts(w, d), 'f1')
      let made = during ? null : making()
      await made
      d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
        const stored = await backend.put(...args)
        await (made ??= making())
        return stored
      } }))
      await stopSharing(d.parts, 'f1')
      expect(await texts((await made)!)).toEqual(ALL)
      expect(d.library.view().nodes.get('f1')).toMatchObject({ sharedAt: null })
      await d.pass()
      expect(w.server.objectUrls(ACCOUNT)).toHaveLength(FILES.length + 1)
    })

    // That takes as long as storing every file again does, and the list of the new link would be out of date each time it is stored.
    test('leave it every file when it is made in the middle of the end of a large one, and its list is not stored over and over', async () => {
      const w = storageWorld()
      const d = await w.device()
      const ids = Array.from({ length: 30 }, (_, index) => `n${index}`)
      await d.library.commit([...folder('top', 'Many'), { e: 'album', id: 'best', g: 'info', v: { name: 'Best', createdAt: 1 } }])
      for (const id of ids) await d.addFile(id, `${id}.txt`, `text of ${id}`, [FKN_BACKEND], 'top')
      await d.library.commit(ids.map((k): Draft => ({ e: 'album', id: 'best', g: 'item', k, v: 1 })))
      const shareId = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
      const away = await w.device()
      let lists = 0
      away.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
        if (args[0] instanceof Blob) lists++
        return backend.put(...args)
      } }))
      let making: Promise<string> | null = null
      await endShare(d.parts, shareId, done => {
        if (done === 5) making = away.library.sync().then(() => createShare(shareParts(w, away), { kind: 'album', target: 'best' }))
      })
      const id = await making!
      const list = (await manifestOf(w, away.library.view().shares.get(id)!))!
      expect(await Promise.all(list.files.map(({ locator, key }) => textAnonymously(w, locator, key)))).toEqual(list.files.map(({ name }) => `text of ${name.replace('.txt', '')}`))
      expect(list.files).toHaveLength(ids.length)
      expect(lists).toBeLessThanOrEqual(3)
    })

    test('store only those files again that the new one has too', async () => {
      const { w, d, away, shareId, texts } = await twoDevices()
      await d.library.commit([
        { e: 'share', id: shareId, g: 'ending', v: true },
        { e: 'album', id: 'one', g: 'info', v: { name: 'One', createdAt: 1 } },
        { e: 'album', id: 'one', g: 'item', k: 'f1', v: 1 },
      ])
      await away.library.sync()
      let again = 0
      away.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
        if (!(args[0] instanceof Blob)) again++
        return backend.put(...args)
      } }))
      const id = await createShare(shareParts(w, away), { kind: 'album', target: 'one' })
      expect([again, await texts(id)]).toEqual([1, new Set(['text of f1'])])
      expect(away.library.view().shares.get(shareId)?.ending).toBe(true)
    })

    // It would be stored for whoever signs in next.
    test('leave no list of a new one behind when the session is closed meanwhile', async () => {
      const { d, away, shareId, making } = await twoDevices()
      await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
      await away.library.sync()
      let lists = 0
      away.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
        if (args[0] instanceof Blob) lists++
        else away.library.close()
        return backend.put(...args)
      } }))
      await expect(making()).rejects.toThrow('The library is closed.')
      expect(lists).toBe(0)
    })

    // As a large video on a weak connection. The person has just stopped the link to make it again without places.
    test.for(['unavailable', 'integrity', 'invalid'] as const)('hold up no new one when a file cannot be stored again now, whose old copy goes once the new one ends too: %s', async code => {
      const { w, d, away, shareId, texts, making } = await twoDevices()
      const old = pairOf(d, 'c-f1')!
      const stuck = pairOf(d, 'c-f2')!
      await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
      await away.library.sync()
      away.wraps.set(FKN_BACKEND, backend => ({ ...backend, open: (replica, ...rest) => (replica.locator === stuck[0]
        ? Promise.reject(platformError(code, 'The upload broke off'))
        : backend.open(replica, ...rest)) }))
      const id = await making()
      expect(await texts(id)).toEqual(ALL)
      away.wraps.clear()
      await endShare(away.parts, id)
      await resumeEnding(away.parts)
      expect([await openAnonymously(w, ...old), await openAnonymously(w, ...stuck)]).toEqual([null, null])
      expect(away.library.view().shares.size).toBe(0)
    })

    test.for([['another device', false], ['the same device', true]] as const)('leave it every file when it ends on %s while the list of the new one is stored', async ([, same]) => {
      const { w, d, away, shareId, texts, making } = await twoDevices()
      await endShare(d.parts, shareId)
      await shareFile(shareParts(w, d), 'f1')
      await away.library.sync()
      let ending: Promise<void> | null = null
      away.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
        await (ending ??= stopSharing(same ? { ...away.parts, backends: () => new Map([[FKN_BACKEND, backend]]) } : d.parts, 'f1'))
        return backend.put(...args)
      } }))
      expect(await texts(await making())).toEqual(ALL)
      expect(away.library.view().nodes.get('f1')).toMatchObject({ sharedAt: null })
    })
  })

  test.for([['before', false], ['while', true]] as const)('of a folder deleted for good, %s its files are removed, stores none of them again', async ([, during]) => {
    const { w, d, shareId } = await fiveFiles()
    await purge(d.parts, ['top'])
    let puts = 0
    let ending: Promise<void> | null = null
    const end = () => (ending ??= endShare(d.parts, shareId))
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      put: (...args) => {
        puts++
        return backend.put(...args)
      },
      remove: async replica => {
        await backend.remove(replica)
        if (during) void end()
      },
    }))
    if (!during) await end()
    await d.pass()
    await end()
    expect(puts).toBe(0)
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect([d.library.view().contents.size, d.library.view().shares.size]).toEqual([0, 0])
  })

  test('two devices that finish a link at the same time share the work', async () => {
    const w = storageWorld()
    const d = await w.device()
    const ids = Array.from({ length: 40 }, (_, index) => `n${index}`)
    await d.library.commit(folder('top', 'Many'))
    for (const id of ids) await d.addFile(id, `${id}.txt`, `text of ${id}`, [FKN_BACKEND], 'top')
    const shareId = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
    const second = await w.device()
    let puts = 0
    for (const { wraps } of [d, second]) wraps.set(FKN_BACKEND, backend => ({ ...backend, put: (...args) => {
      puts++
      return backend.put(...args)
    } }))
    await Promise.all([d, second].map(({ parts }) => finishEnding(parts, shareId)))
    await second.library.sync()
    expect(second.library.view().shares.size).toBe(0)
    expect(puts).toBeLessThan(62)
    expect(await Promise.all(ids.map(id => second.read(`${id}.txt`)))).toEqual(ids.map(id => `text of ${id}`))
  })

  test.for([['read', true], ['stored again', false]] as const)('a copy that another device has seen to before it is %s here stays, and is no failure', async ([, read]) => {
    const { w, d, shareId } = await fiveFiles()
    const list = d.library.view().shares.get(shareId)!.manifest.locator
    await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
    const second = await w.device()
    let other: Promise<void> | null = null
    const wait = () => (other ??= finishEnding(second.parts, shareId))
    d.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      open: (...args) => (read ? wait().then(() => backend.open(...args)) : backend.open(...args)),
      put: (...args) => backend.put(...args).then(stored => wait().then(() => stored)),
    }))
    await finishEnding(d.parts, shareId)
    expect(d.library.view().shares.size).toBe(0)
    expect(w.server.objectUrls(ACCOUNT).sort()).toEqual([list, ...FILES.map(id => fknOf(second, `c-${id}`)!.locator)].sort())
  })

  test('ending a link already ending goes straight to finishing it, and removes no manifest again', async () => {
    const { w, d, shareId } = await fiveFiles()
    const manifest = d.library.view().shares.get(shareId)!.manifest.locator
    await expect(endShare(d.parts, shareId, done => {
      if (done === 2) d.library.close()
    })).rejects.toThrow()
    const other = await w.device()
    const removed: string[] = []
    other.wraps.set(FKN_BACKEND, backend => ({
      ...backend,
      remove: replica => {
        removed.push(replica.locator)
        return backend.remove(replica)
      },
    }))
    const progress: number[][] = []
    await endShare(other.parts, shareId, (done, total) => progress.push([done, total]))
    expect(removed).not.toContain(manifest)
    expect(progress.length).toBeGreaterThan(0)
    expect(other.library.view().shares.has(shareId)).toBe(false)
  })

  test('resumeEnding runs under the shares lock, and does nothing when another context holds it', async () => {
    const { d, shareId } = await fiveFiles()
    await d.library.commit([{ e: 'share', id: shareId, g: 'ending', v: true }])
    const names: string[] = []
    await resumeEnding(d.parts, {
      ...webLocks(),
      tryRun: async name => {
        names.push(name)
        return null
      },
    })
    expect(names).toEqual([`drive:shares:${d.library.libraryId()}`])
    expect(d.library.view().shares.get(shareId)?.ending).toBe(true)
    await resumeEnding(d.parts, webLocks())
    expect(d.library.view().shares.has(shareId)).toBe(false)
    expect(FILES.every(id => fknOf(d, `c-${id}`)?.key !== undefined)).toBe(true)
  })
})
