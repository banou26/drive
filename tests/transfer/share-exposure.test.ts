// One FKN copy can be named by several links at once. Ending one link must never break another that still names the
// copy, and the last link to end must store it again, or a key someone kept would still open it.
import type { Draft } from '../../src/domain/ops'
import type { Device } from './photo-rig'

import { describe, expect, test } from 'vite-plus/test'

import { FKN_BACKEND } from '../../src/domain/types'
import { collect } from '../../src/transfer/collect'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { stopSharing } from '../../src/transfer/reshare'
import { ACCOUNT } from '../library/helpers'
import { manualPacks } from './photo-rig'
import { fknOf, openAnonymously, pairOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, storageWorld } from './storage-rig'

const WEEK = 7 * 24 * 60 * 60 * 1000

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  await tripTree(d)
  const share = (kind: 'folder' | 'album', target: string) => createShare(shareParts(w, d), { kind, target })
  const shareFile = (id: string, at: number | null = 1) => d.library.commit([{ e: 'file', id, g: 'share', v: at }])
  const opens = async (pair: readonly [string, string]) => textAnonymously(w, ...pair)
  return { w, d, share, shareFile, opens }
}

const twin = (d: Device): Promise<void> => d.library.commit([
  { e: 'file', id: 'twin', g: 'born', v: 1 },
  { e: 'file', id: 'twin', g: 'name', v: 'twin.txt' },
  { e: 'file', id: 'twin', g: 'parent', v: null },
  { e: 'file', id: 'twin', g: 'body', v: { contentId: 'c-a', modifiedAt: 1 } },
] satisfies Draft[])

describe('the shared-bytes rule', () => {
  test('a file in a folder link that has its own link keeps its key when the folder link ends, and is re-keyed when its own ends', async () => {
    const { d, share, shareFile, opens } = await setup()
    await shareFile('a')
    const before = pairOf(d, 'c-a')!
    const other = pairOf(d, 'c-b')!
    await endShare(d.parts, await share('folder', 'top'))
    expect(pairOf(d, 'c-a')).toEqual(before)
    expect(await opens(before)).toBe('aaa')
    expect(pairOf(d, 'c-b')![0]).not.toBe(other[0])
    expect(await opens(other)).toBe(null)
    await stopSharing(d.parts, 'a')
    expect(pairOf(d, 'c-a')![0]).not.toBe(before[0])
    expect(await opens(before)).toBe(null)
  })

  test('two folder links naming one file: ending the first leaves it, ending the second re-keys it', async () => {
    const { d, share, opens } = await setup()
    const outer = await share('folder', 'top')
    const inner = await share('folder', 'sub')
    const a = pairOf(d, 'c-a')!
    const b = pairOf(d, 'c-b')!
    await endShare(d.parts, outer)
    expect(await opens(a)).toBe(null)
    expect(pairOf(d, 'c-b')).toEqual(b)
    expect(await opens(b)).toBe('bbb')
    expect(d.library.view().shares.has(outer)).toBe(false)
    await endShare(d.parts, inner)
    expect(pairOf(d, 'c-b')![0]).not.toBe(b[0])
    expect(await opens(b)).toBe(null)
  })

  test('ending a file link while a folder link names its content only clears the flag', async () => {
    const { d, share, shareFile, opens } = await setup()
    await shareFile('a')
    const folderLink = await share('folder', 'top')
    const before = pairOf(d, 'c-a')!
    await stopSharing(d.parts, 'a')
    const node = d.library.view().nodes.get('a')
    expect(node?.sharedAt).toBe(null)
    expect(pairOf(d, 'c-a')).toEqual(before)
    expect(await opens(before)).toBe('aaa')
    await endShare(d.parts, folderLink)
    expect(await opens(before)).toBe(null)
  })

  test('two files on one content, one in the folder link: the other one shared keeps the copy until its own link ends', async () => {
    const { d, share, shareFile, opens } = await setup()
    await twin(d)
    await shareFile('twin')
    const before = pairOf(d, 'c-a')!
    await endShare(d.parts, await share('folder', 'top'))
    expect(pairOf(d, 'c-a')).toEqual(before)
    await stopSharing(d.parts, 'twin')
    expect(await opens(before)).toBe(null)
    expect(await d.read('twin.txt')).toBe('aaa')
  })

  test('two files on one content, one in the folder link: the other one unshared does not hold the copy back', async () => {
    const { d, share, opens } = await setup()
    await twin(d)
    const before = pairOf(d, 'c-a')!
    await endShare(d.parts, await share('folder', 'top'))
    expect(pairOf(d, 'c-a')![0]).not.toBe(before[0])
    expect(await opens(before)).toBe(null)
    expect(await d.read('twin.txt')).toBe('aaa')
    expect(await d.read('a.txt')).toBe('aaa')
  })
})

describe('keeping a link alive', () => {
  test('collect keeps a live link manifest and pack, and removes them once the link is dead and they are old', async () => {
    const { w, d, share } = await setup()
    const packs = manualPacks(d)
    packs.add('c-a', Uint8Array.of(1, 2, 3), '#000000')
    await packs.flush()
    const id = await share('folder', 'top')
    const { manifest, pack } = d.library.view().shares.get(id)!
    await w.server.advance(WEEK)
    const parts = { ...d.parts, journal: createMemoryJobStore() }
    expect(await collect(parts, w.server.time())).toBe(0)
    expect(w.server.state.objects.has(manifest.locator)).toBe(true)
    expect(w.server.state.objects.has(pack!.locator)).toBe(true)
    await d.library.commit([{ e: 'share', id, g: 'dead', v: true }])
    expect(await collect(parts, w.server.time())).toBe(2)
    expect(await openAnonymously(w, manifest.locator, manifest.key)).toBe(null)
    expect(w.server.state.objects.has(pack!.locator)).toBe(false)
  })

  // Two devices that store a copy again in the same moment name the later one, and a link may list the other.
  test('collect keeps a copy that only the list of a live link names, and removes it once the link is ending', async () => {
    const { w, d, share } = await setup()
    const id = await share('folder', 'top')
    const [, [contentId, locator]] = d.library.view().shares.get(id)!.exposed as [unknown, [string, string]]
    const { replica: { backendId, ...replica } } = await d.fkn.put(new Blob(['bbb']))
    await d.library.commit([{ e: 'content', id: contentId, g: 'replica', k: backendId, v: replica }])
    await w.server.advance(WEEK)
    const parts = { ...d.parts, journal: createMemoryJobStore() }
    await collect(parts, w.server.time())
    expect(w.server.state.objects.has(locator)).toBe(true)
    await d.library.commit([{ e: 'share', id, g: 'ending', v: true }])
    await collect(parts, w.server.time())
    expect([w.server.state.objects.has(locator), w.server.state.objects.has(replica.locator)]).toEqual([false, true])
  })

  test('evacuating FKN keeps every copy a live link names and drops the rest', async () => {
    const w = storageWorld()
    const d = await w.device()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    await tripTree(d, [primary, FKN_BACKEND])
    await d.addFile('c', 'c.txt', 'ccc', [primary, FKN_BACKEND])
    const id = await createShare(shareParts(w, d), { kind: 'folder', target: 'top' })
    expect(await d.storage.evacuate(FKN_BACKEND)).toEqual({ removed: 1, kept: 2 })
    expect(fknOf(d, 'c-c')).toBeUndefined()
    expect(fknOf(d, 'c-a')).toBeDefined()
    await endShare(d.parts, id)
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(await d.read('a.txt')).toBe('aaa')
  })
})
