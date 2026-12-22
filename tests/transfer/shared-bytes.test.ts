// Two files can share one content: ending one file's share link must never break the other file's link.
import type { Draft } from '../../src/domain/ops'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { parseShare } from '../../src/domain/share-codec'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { stopSharing } from '../../src/transfer/reshare'
import { linkOf } from '../../src/ui/sharing/share-link'
import { ACCOUNT } from '../library/helpers'
import { dav, replicaOn, storageWorld } from './storage-rig'

const TEXT = 'shared bytes'

const twoFiles = async () => {
  const w = storageWorld()
  const d = await w.device()
  const contentId = await d.addFile('a', 'a.txt', TEXT, [FKN_BACKEND])
  const second: Draft[] = [
    { e: 'file', id: 'b', g: 'born', v: 1 },
    { e: 'file', id: 'b', g: 'name', v: 'b.txt' },
    { e: 'file', id: 'b', g: 'parent', v: null },
    { e: 'file', id: 'b', g: 'body', v: { contentId, modifiedAt: 1 } },
  ]
  await d.library.commit([...second, { e: 'file', id: 'a', g: 'share', v: 1 }, { e: 'file', id: 'b', g: 'share', v: 1 }])
  const opens = async (link: string) => {
    const url = new URL(link)
    const { locator, key } = parseShare(url.pathname, url.hash)!
    const object = await d.platform.objects.get(locator, key).catch(() => null)
    return object && new Response(object.stream()).text().catch(() => null)
  }
  const shared = (id: string) => {
    const node = d.library.view().nodes.get(id)
    return node && isFile(node) ? node.sharedAt : undefined
  }
  return { w, d, contentId, opens, shared }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('two files on one content, both shared', () => {
  test('ending A keeps the copy and its key, so B still opens; ending B then stores again under a fresh key', async () => {
    vi.stubGlobal('location', { origin: 'https://drive.example' })
    const { w, d, contentId, opens, shared } = await twoFiles()
    const before = replicaOn(d.library, contentId, FKN_BACKEND)!
    const linkB = linkOf(d.library.view(), 'b')!
    expect(await opens(linkB)).toBe(TEXT)

    await stopSharing(d.parts, 'a')
    expect(shared('a')).toBe(null)
    expect(shared('b')).not.toBe(null)
    expect(replicaOn(d.library, contentId, FKN_BACKEND)).toEqual(before)
    expect(linkOf(d.library.view(), 'b')).toBe(linkB)
    expect(w.server.objectUrls(ACCOUNT)).toEqual([before.locator])
    expect(await opens(linkB)).toBe(TEXT)

    await stopSharing(d.parts, 'b')
    const after = replicaOn(d.library, contentId, FKN_BACKEND)!
    expect(shared('b')).toBe(null)
    expect(after.locator).not.toBe(before.locator)
    expect(after.key).toBeDefined()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([after.locator])
    expect(await opens(linkB)).toBe(null)
    expect(await d.read('a.txt')).toBe(TEXT)
  })

  test('evacuating FKN keeps the copy while either file is shared', async () => {
    const { w, d, contentId } = await twoFiles()
    const primary = await d.storage.add(dav('Box', true))
    await d.storage.setPrimary(primary)
    await d.pass()
    expect(replicaOn(d.library, contentId, primary)).toBeDefined()
    await d.library.commit([{ e: 'file', id: 'a', g: 'share', v: null }])
    expect(await d.storage.evacuate(FKN_BACKEND)).toEqual({ removed: 0, kept: 1 })
    expect(replicaOn(d.library, contentId, FKN_BACKEND)).toBeDefined()
    await d.library.commit([{ e: 'file', id: 'b', g: 'share', v: null }, { e: 'file', id: 'a', g: 'share', v: 1 }])
    expect(await d.storage.evacuate(FKN_BACKEND)).toEqual({ removed: 0, kept: 1 })
    await d.library.commit([{ e: 'file', id: 'a', g: 'share', v: null }])
    expect(await d.storage.evacuate(FKN_BACKEND)).toEqual({ removed: 1, kept: 0 })
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
  })
})
