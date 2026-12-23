// A folder or album link hands its manifest's keys to anyone holding it, so the manifest has to open with no account,
// list only that folder's files, carry pictures only from a pack of its own, and leave nothing behind when it fails.
import type { Backend } from '../../src/backends/port'
import type { Library } from '../../src/library/library'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { isPack } from '../../src/domain/photos'
import { FKN_BACKEND } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { makeFailure } from '../../src/ui/sharing/links'
import { ACCOUNT, file } from '../library/helpers'
import { manualPacks } from './photo-rig'
import { fknOf, manifestOf, openAnonymously, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, storageWorld } from './storage-rig'

const failingPut = (d: Device, failAt: number) => {
  let puts = 0
  d.wraps.set(FKN_BACKEND, (backend: Backend): Backend => ({
    ...backend,
    put: (...args) => (++puts === failAt ? Promise.reject(platformError('quota', 'Storage quota exceeded')) : backend.put(...args)),
  }))
}

const withPictures = async () => {
  const w = storageWorld()
  const d = await w.device()
  await tripTree(d)
  await d.addFile('out', 'out.txt', 'ooo', [FKN_BACKEND])
  const pictures: Record<string, Uint8Array> = { 'c-a': Uint8Array.of(1, 2, 3), 'c-b': Uint8Array.of(4, 5), 'c-out': Uint8Array.of(6, 7, 8, 9) }
  const packs = manualPacks(d)
  for (const [id, bytes] of Object.entries(pictures)) packs.add(id, bytes, '#0a0b0c')
  await packs.flush()
  return { w, d, pictures }
}

const onlyReplicasStored = (w: ReturnType<typeof storageWorld>, library: Library) => {
  const replicas = new Set([...library.view().contents.values()].flatMap(content => content.replicas.map(replica => replica.locator)))
  return w.server.objectUrls(ACCOUNT).filter(url => !replicas.has(url))
}

describe('createShare', () => {
  test('the manifest opens with no account, lists the tree, and each file opens with its listed key', async () => {
    const { w, d } = await withPictures()
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const share = d.library.view().shares.get(id)!
    expect(share).toMatchObject({ kind: 'folder', target: 'top', name: 'Trip', count: 2, ending: false })
    expect(share.exposed).toEqual([['c-a', fknOf(d, 'c-a')!.locator], ['c-b', fknOf(d, 'c-b')!.locator]])
    const manifest = (await manifestOf(w, share))!
    expect(manifest).toMatchObject({ v: 1, kind: 'folder', name: 'Trip', madeAt: w.server.time() })
    expect(manifest.folders).toEqual([{ name: 'Trip', parent: -1 }, { name: 'Day 1', parent: 0 }])
    expect(manifest.files.map(each => [each.name, each.folder, each.size])).toEqual([['a.txt', 0, 3], ['b.txt', 1, 3]])
    expect(await Promise.all(manifest.files.map(each => textAnonymously(w, each.locator, each.key)))).toEqual(['aaa', 'bbb'])
  })

  test('the link pack holds only its files pictures, and no library pack locator or key is in the manifest', async () => {
    const { w, d, pictures } = await withPictures()
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const share = d.library.view().shares.get(id)!
    const manifest = (await manifestOf(w, share))!
    const pack = (await openAnonymously(w, manifest.pack!.locator, manifest.pack!.key))!
    expect(pack.length).toBe(5)
    expect(share.pack).toEqual(manifest.pack)
    for (const [index, contentId] of ['c-a', 'c-b'].entries()) {
      const thumb = manifest.files[index]!.thumb!
      expect(thumb.tint).toBe('#0a0b0c')
      expect(pack.slice(thumb.offset, thumb.offset + thumb.length)).toEqual(pictures[contentId])
    }
    const text = new TextDecoder().decode((await openAnonymously(w, share.manifest.locator, share.manifest.key))!)
    const libraryPacks = [...d.library.view().contents.values()].filter(isPack)
    expect(libraryPacks).toHaveLength(1)
    for (const content of libraryPacks) {
      expect(text).not.toContain(content.key)
      for (const replica of content.replicas) expect(text).not.toContain(replica.locator)
    }
  })

  /** Runs `change` with the number of each new object on FKN before that is stored: the pack of pictures, then the list. */
  const beforePut = (d: Device, change: (nth: number) => Promise<unknown>) => {
    let puts = 0
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
      await change(++puts)
      return backend.put(...args)
    } }))
    return () => puts
  }

  test.for([['pictures', 1], ['list', 2]] as const)('a file that leaves the folder before the %s of its link can be stored is in neither', async ([, nth]) => {
    const { w, d } = await withPictures()
    beforePut(d, async put => {
      if (put === nth) await d.library.commit([{ e: 'file', id: 'b', g: 'parent', v: null }])
    })
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    const manifest = (await manifestOf(w, d.library.view().shares.get(id)!))!
    expect(manifest.files.map(({ name }) => name)).toEqual(['a.txt'])
    expect((await openAnonymously(w, manifest.pack!.locator, manifest.pack!.key))!).toEqual(Uint8Array.of(1, 2, 3))
    expect(onlyReplicasStored(w, d.library).sort()).toEqual([manifest.pack!.locator, d.library.view().shares.get(id)!.manifest.locator].sort())
  })

  test('files that go on joining the folder do not hold its link up', async () => {
    const { w, d } = await withPictures()
    const puts = beforePut(d, async put => {
      if (put <= 20) await d.library.commit([...file(`n${put}`, `n${put}.txt`, 'top'), { e: 'file', id: `n${put}`, g: 'body', v: { contentId: 'c-a', modifiedAt: 1 } }])
    })
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    expect([puts(), d.library.view().shares.get(id)?.count]).toEqual([2, 2])
  })

  test('a file that is stored nowhere is named, and no link is made', async () => {
    const { w, d } = await withPictures()
    await d.library.commit([{ e: 'content', id: 'c-a', g: 'dead', v: true }])
    const before = w.server.objectUrls(ACCOUNT)
    const failure = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' }).then(() => null, (error: unknown) => error)
    expect(makeFailure(failure)).toBe('The file "a.txt" has no copy a link can reach.')
    expect(w.server.objectUrls(ACCOUNT)).toEqual(before)
  })

  test('an album link lists its live items with no folders', async () => {
    const w = storageWorld()
    const d = await w.device()
    await tripTree(d)
    await d.library.commit([
      { e: 'album', id: 'al', g: 'info', v: { name: 'Best', createdAt: 1 } },
      { e: 'album', id: 'al', g: 'item', k: 'b', v: 1 },
      { e: 'file', id: 'a', g: 'trash', v: 5 },
      { e: 'album', id: 'al', g: 'item', k: 'a', v: 2 },
    ])
    const id = await createShare(shareParts(w, d), { kind: 'album', target: 'al' })
    const share = d.library.view().shares.get(id)!
    const manifest = (await manifestOf(w, share))!
    expect(manifest).toMatchObject({ kind: 'album', name: 'Best', folders: [], pack: null })
    expect(manifest.files.map(each => [each.name, each.folder])).toEqual([['b.txt', -1]])
  })

  test('with FKN not a target, the link has copies of its own of files kept elsewhere; ending it removes them', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    await tripTree(d, [primary])
    expect(fknOf(d, 'c-a')).toBeUndefined()
    const progress: number[][] = []
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' }, (done, total) => progress.push([done, total]))
    expect(progress).toEqual([[1, 2], [2, 2]])
    const manifest = (await manifestOf(w, d.library.view().shares.get(id)!))!
    expect([fknOf(d, 'c-a'), fknOf(d, 'c-b')]).toEqual([undefined, undefined])
    expect(await Promise.all(manifest.files.map(each => textAnonymously(w, each.locator, each.key)))).toEqual(['aaa', 'bbb'])
    await endShare(d.parts, id)
    expect([...d.library.view().contents.keys()].sort()).toEqual(['c-a', 'c-b'])
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(d.library.view().shares.size).toBe(0)
    expect([await d.read('a.txt'), await d.read('b.txt')]).toEqual(['aaa', 'bbb'])
  })

  test('a quota rejection while copying ends the operation: no manifest, no link pack and no share', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    await tripTree(d, [primary])
    await d.addFile('c', 'c.txt', 'ccc', [primary], 'top')
    failingPut(d, 2)
    await expect(createShare(shareParts(w, d), { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'quota' })
    expect(d.library.view().shares.size).toBe(0)
    expect(onlyReplicasStored(w, d.library)).toEqual([])
  })

  test('a quota rejection at the manifest removes the link pack already stored', async () => {
    const { w, d } = await withPictures()
    const before = w.server.objectUrls(ACCOUNT).sort()
    failingPut(d, 2)
    await expect(createShare(shareParts(w, d), { kind: 'folder', target: 'top' })).rejects.toMatchObject({ code: 'quota' })
    expect(d.library.view().shares.size).toBe(0)
    expect(w.server.objectUrls(ACCOUNT).sort()).toEqual(before)
  })

  test('a commit that fails removes the manifest and the link pack', async () => {
    const { w, d } = await withPictures()
    const before = w.server.objectUrls(ACCOUNT).sort()
    const library = { ...d.library, commit: () => Promise.reject(new Error('The library is closed.')) }
    const parts = { ...shareParts(w, d), library }
    await expect(createShare(parts, { kind: 'folder', target: 'top' })).rejects.toThrow('closed')
    expect(w.server.objectUrls(ACCOUNT).sort()).toEqual(before)
    expect(d.library.view().shares.size).toBe(0)
  })

  test('refuses an empty folder, a folder of trashed files, a second link to one folder, and an unknown target', async () => {
    const w = storageWorld()
    const d = await w.device()
    await tripTree(d)
    await d.library.commit([
      { e: 'folder', id: 'empty', g: 'born', v: 1 }, { e: 'folder', id: 'empty', g: 'name', v: 'Empty' }, { e: 'folder', id: 'empty', g: 'parent', v: null },
      ...file('t', 't.txt', 'empty'), { e: 'file', id: 't', g: 'trash', v: 3 },
    ])
    const parts = shareParts(w, d)
    await expect(createShare(parts, { kind: 'folder', target: 'empty' })).rejects.toThrow('nothing to share')
    await expect(createShare(parts, { kind: 'album', target: 'top' })).rejects.toThrow('nothing to share')
    const first = await createShare(parts, { kind: 'folder', target: 'top' })
    await expect(createShare(parts, { kind: 'folder', target: 'top' })).rejects.toThrow('already has a link')
    expect([...d.library.view().shares.keys()]).toEqual([first])
    await endShare(d.parts, first)
    const second = await createShare(parts, { kind: 'folder', target: 'top' })
    expect(d.library.view().shares.get(second)?.count).toBe(2)
  })
})
