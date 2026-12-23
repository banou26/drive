// A share link reaches only what is on FKN, so a link to a file kept elsewhere has a copy of its own there, which goes with
// it. So does the file's own FKN copy, from settings of before, when they no longer ask for one.
import type { FileNode } from '../../src/domain/types'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createProviders } from '../../src/app/providers'
import { parseShare } from '../../src/domain/share-codec'
import { fknCopy, linkedOf } from '../../src/domain/share-manifest'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { platformError } from '../../src/platform/port'
import { createShare } from '../../src/transfer/collection-share'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { linkOf } from '../../src/ui/sharing/share-link'
import { createFakePlatform } from '../fake/platform'
import { ACCOUNT } from '../library/helpers'
import { manifestOf, shareParts, textAnonymously, tripTree } from './share-rig'
import { dav, replicaOn, storageWorld } from './storage-rig'

afterEach(() => {
  vi.unstubAllGlobals()
})

const setup = async (fknMirror: boolean, already = false) => {
  const w = storageWorld()
  const d = await w.device()
  const primary = await d.storage.add(dav('Box', true))
  await d.storage.setPrimary(primary)
  await d.storage.setFknMirror(fknMirror)
  await d.addFile('f1', 'a.txt', 'shared bytes', already ? [FKN_BACKEND, primary] : [primary])
  const share = () => shareFile(shareParts(w, d), 'f1', {}, d.health)
  const sharedAt = () => {
    const node = d.library.view().nodes.get('f1')
    return node && isFile(node) ? node.sharedAt : undefined
  }
  /** The FKN copy that the link opens. */
  const opened = () => {
    const node = d.library.view().nodes.get('f1')
    return node && isFile(node) ? fknCopy(d.library.view(), linkedOf(node)) : null
  }
  return { w, d, primary, share, sharedAt, opened }
}

describe('sharing a file kept elsewhere', () => {
  test('makes a copy for the link first, which opens with no account', async () => {
    const { w, d, share, sharedAt } = await setup(false)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    await share()
    expect(sharedAt()).not.toBe(null)
    vi.stubGlobal('location', { origin: 'https://drive.example' })
    const url = new URL(linkOf(d.library.view(), 'f1')!)
    const link = parseShare(url.pathname, url.hash)!
    const blob = await createFakePlatform(w.server, { account: null }).objects.get(link.locator, link.key)
    expect(await new Response(blob.stream()).text()).toBe('shared bytes')
  })

  test('works for one that is switched off on FKN, and its copy there goes with the link', async () => {
    const { w, d, share, sharedAt } = await setup(true)
    await d.library.commit([{ e: 'content', id: 'c-f1', g: 'omit', k: FKN_BACKEND, v: true }])
    await share()
    await d.pass()
    expect([typeof sharedAt(), w.server.objectUrls(ACCOUNT).length]).toEqual(['number', 1])
    await stopSharing(d.parts, 'f1')
    await d.pass()
    expect([sharedAt(), w.server.objectUrls(ACCOUNT)]).toEqual([null, []])
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([FKN_BACKEND])
  })

  // Where the settings ask for a copy on FKN, none is made of a file in the trash.
  test('works for a file that goes to the trash meanwhile', async () => {
    const { w, d, share, opened } = await setup(true)
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: async (...args) => {
      await d.library.commit([{ e: 'file', id: 'f1', g: 'trash', v: 1 }])
      return backend.put(...args)
    } }))
    await share()
    expect(await textAnonymously(w, opened()!.locator, opened()!.key)).toBe('shared bytes')
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
  })

  test.for([['of its own', false], ['of the file', true]] as const)('the copy %s that a link hands out has a key that opens no other copy', async ([, fknMirror]) => {
    const { d, share, opened } = await setup(fknMirror)
    await share()
    expect(opened()?.key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(opened()?.key).not.toBe(d.library.view().contents.get('c-f1')!.key)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)?.locator).toBe(fknMirror ? opened()!.locator : undefined)
  })

  test.for([['of the link', false], ['of the file', true]] as const)('ending the link drops the FKN copy %s without storing it again when FKN is not a target', async ([, already]) => {
    const { w, d, share, sharedAt } = await setup(false, already)
    await share()
    expect(w.server.objectUrls(ACCOUNT)).toHaveLength(1)
    await stopSharing(d.parts, 'f1')
    expect(sharedAt()).toBe(null)
    expect(replicaOn(d.library, 'c-f1', FKN_BACKEND)).toBeUndefined()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
    expect(await d.read('a.txt')).toBe('shared bytes')
  })

  test('ending the link stores the FKN copy again when another device has let go of the other copy', async () => {
    const { w, d, primary, share, sharedAt } = await setup(false, true)
    await share()
    const old = replicaOn(d.library, 'c-f1', FKN_BACKEND)!
    const away = await w.device()
    await createProviders(away.parts).set('f1', primary, false)
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, put: () => Promise.reject(platformError('unavailable', 'offline')) }))
    await expect(stopSharing(d.parts, 'f1')).rejects.toThrow('offline')
    expect(sharedAt()).not.toBe(null)
    d.wraps.clear()
    await stopSharing(d.parts, 'f1')
    expect(sharedAt()).toBe(null)
    const now = replicaOn(d.library, 'c-f1', FKN_BACKEND)!
    expect(now.locator).not.toBe(old.locator)
    await d.pass()
    expect(w.server.objectUrls(ACCOUNT)).toEqual([now.locator])
    expect(await d.read('a.txt')).toBe('shared bytes')
  })

  // Storage with readable names is open to other programs, and a link must not hand out what one of those put there.
  test.for([
    ['the file', false, false], ['the file, which goes to FKN too', false, true], ['its folder', true, false], ['its folder, which goes to FKN too', true, true],
  ] as const)('is not possible for %s when another file lies where the only copy was', async ([, inFolder, fknMirror]) => {
    const w = storageWorld()
    const d = await w.device()
    const nas = await d.storage.add(dav('Nas', false))
    await d.storage.setPrimary(nas)
    await d.storage.setFknMirror(fknMirror)
    await tripTree(d, [nas])
    w.storeOf(nas).objects.set('Trip/a.txt', { bytes: new TextEncoder().encode('my diary'), modified: 2 })
    const parts = shareParts(w, d)
    await expect(inFolder ? createShare(parts, { kind: 'folder', target: 'top' }) : shareFile(parts, 'a')).rejects.toThrow('The file "a.txt" cannot be read now.')
    const other = inFolder && fknMirror ? [replicaOn(d.library, 'c-b', FKN_BACKEND)?.locator] : []
    expect([replicaOn(d.library, 'c-a', FKN_BACKEND), w.server.objectUrls(ACCOUNT)]).toEqual([undefined, other])
  })

  test('ending the link leaves the FKN copy of the file to a link that another device has just made', async () => {
    const { w, d, share, sharedAt } = await setup(false, true)
    await d.library.commit([
      { e: 'album', id: 'best', g: 'info', v: { name: 'Best', createdAt: 1 } },
      { e: 'album', id: 'best', g: 'item', k: 'f1', v: 1 },
    ])
    await share()
    const away = await w.device()
    const id = await createShare(shareParts(w, away), { kind: 'album', target: 'best' })
    await stopSharing(d.parts, 'f1')
    await d.pass()
    expect(sharedAt()).toBe(null)
    const { files: [file] } = (await manifestOf(w, d.library.view().shares.get(id)!))!
    expect(await textAnonymously(w, file!.locator, file!.key)).toBe('shared bytes')
  })

  test('ending the link of a file that was switched off on FKN meanwhile leaves it off', async () => {
    const { w, d, share } = await setup(true, true)
    await share()
    await d.library.commit([{ e: 'content', id: 'c-f1', g: 'omit', k: FKN_BACKEND, v: true }])
    await stopSharing(d.parts, 'f1')
    await d.pass()
    expect(d.library.view().contents.get('c-f1')?.omitted).toEqual([FKN_BACKEND])
    expect(w.server.objectUrls(ACCOUNT)).toEqual([])
  })

  test.for([['of its own', false], ['of the file', true]] as const)('a link to a copy %s that another device has just ended is not ended again', async ([, fknMirror]) => {
    const { w, d, share, sharedAt } = await setup(fknMirror)
    await share()
    const away = await w.device()
    await stopSharing(away.parts, 'f1')
    const left = w.server.objectUrls(ACCOUNT)
    await stopSharing(d.parts, 'f1')
    expect([sharedAt(), w.server.objectUrls(ACCOUNT)]).toEqual([null, left])
    expect(left).toHaveLength(fknMirror ? 1 : 0)
  })

  test('a link whose copy is gone can be ended', async () => {
    const { d, share, sharedAt, opened } = await setup(false)
    await share()
    const node = d.library.view().nodes.get('f1')!
    await d.library.commit([{ e: 'content', id: linkedOf(node as FileNode), g: 'dead', v: true }])
    expect([typeof sharedAt(), opened()]).toEqual(['number', null])
    await stopSharing(d.parts, 'f1')
    expect(sharedAt()).toBe(null)
    expect(await d.read('a.txt')).toBe('shared bytes')
  })

  test('ending the link stores the FKN copy again under a key of its own when FKN mirrors', async () => {
    const { w, d, share, sharedAt } = await setup(true)
    await share()
    const old = replicaOn(d.library, 'c-f1', FKN_BACKEND)!
    await stopSharing(d.parts, 'f1')
    const now = replicaOn(d.library, 'c-f1', FKN_BACKEND)!
    expect(sharedAt()).toBe(null)
    expect(now.locator).not.toBe(old.locator)
    expect(now.key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(w.server.objectUrls(ACCOUNT)).toEqual([now.locator])
  })

  test.for([
    ['cannot be removed as it is dropped', false, false],
    ['cannot be removed as it is stored again', true, false],
    ['is still there when the tab closes as it is dropped', false, true],
    ['is still there when the tab closes as it is stored again', true, true],
  ] as const)('the copy a link opened goes later when it %s', async ([, fknMirror, closes]) => {
    const { w, d, share } = await setup(fknMirror, true)
    await share()
    const old = replicaOn(d.library, 'c-f1', FKN_BACKEND)!
    d.wraps.set(FKN_BACKEND, backend => ({ ...backend, remove: async () => {
      if (closes) d.library.close()
      throw platformError('unavailable', 'no')
    } }))
    await stopSharing(d.parts, 'f1')
    expect(w.server.objectUrls(ACCOUNT)).toContain(old.locator)
    await (await w.device()).pass()
    const kept = replicaOn(d.library, 'c-f1', FKN_BACKEND)
    expect(w.server.objectUrls(ACCOUNT)).toEqual(kept ? [kept.locator] : [])
    expect(kept !== undefined).toBe(fknMirror)
  })
})
