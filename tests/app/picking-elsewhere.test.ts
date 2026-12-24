// The picker's page has an origin of its own, so no channel tells it what a tab of Drive does: a link that was stopped
// there has to be noticed at the press, and one that was made there is not handed over before the person has seen it.
import type { Item } from '../../src/app/attaching'
import type { Media } from '../../src/domain/types'
import type { Device } from '../transfer/photo-rig'

import { readFileSync } from 'node:fs'

import { afterEach, expect, test } from 'vite-plus/test'

import { keyOf, linkTo } from '../../src/app/attaching'
import { createPicking } from '../../src/app/picking'
import { parseShare } from '../../src/domain/share-codec'
import { createShare, endShare } from '../../src/transfer/collection-share'
import { shareFile, stopSharing } from '../../src/transfer/reshare'
import { makeFailure } from '../../src/ui/sharing/links'
import { addPhoto } from '../transfer/photo-rig'
import { openAnonymously, tripTree } from '../transfer/share-rig'
import { storageWorld } from '../transfer/storage-rig'

const FILE: Item = { kind: 'file', target: 'a' }
const PHOTO: Item = { kind: 'file', target: 'p' }
const TRIP: Item = { kind: 'folder', target: 'top' }

const PLACED = new Uint8Array(readFileSync(new URL('../e2e/media/harbour-placed.heic', import.meta.url)))
const MEDIA: Media = { kind: 'image', takenAt: 5, width: 64, height: 48, place: [12.582, 98.135] }

const closers: Array<() => void> = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/** Trip and a photo that says where it was taken, and the picker as it opens on them once `before` has run in Drive. */
const setup = async (before: (parts: Device['parts'] & { now: () => number }) => Promise<unknown> = async () => {}) => {
  const w = storageWorld()
  const d: Device = await w.device()
  await tripTree(d)
  await addPhoto(d, 'p', PLACED, { mime: 'image/heic', name: 'p.heic', media: MEDIA })
  await d.library.commit([{ e: 'file', id: 'p', g: 'parent', v: 'top' }])
  const parts = { ...d.parts, now: w.server.time }
  await before(parts)
  const { library, makeLinks, close } = createPicking({ platform: d.platform, account: { name: 'alice' } as never, flushDelay: 0 })
  closers.push(close)
  await library.sync()
  const press = (item: Item) => makeLinks([item], { places: false, signal: new AbortController().signal, onProgress: () => {} })
  const opens = async (item: Item) => {
    const { pathname, hash } = new URL(linkTo(library.view(), item)!.url)
    const { locator, key } = parseShare(pathname, hash)!
    return await openAnonymously(w, locator, key) !== null
  }
  return { d, parts, press, opens }
}

const CHANGED = ['This has changed, so look at it again.']
const said = (failed: ReadonlyMap<string, unknown>) => [...failed.values()].map(makeFailure)

test('a file or a folder whose link was stopped in Drive since is looked at again, and then gets one that opens', async () => {
  let made = ''
  const { parts, press, opens } = await setup(async parts => {
    await shareFile(parts, 'a')
    made = await createShare(parts, { kind: 'folder', target: 'top' })
  })
  await endShare(parts, made)
  await stopSharing(parts, 'a')
  for (const item of [FILE, TRIP]) expect(await opens(item)).toBe(false)
  expect(said(await press(FILE))).toEqual(CHANGED)
  expect(await press(TRIP)).toEqual(new Map())
  expect(await press(FILE)).toEqual(new Map())
  for (const item of [FILE, TRIP]) expect(await opens(item)).toBe(true)
})

test('one that got a link in Drive since is not handed over before it was seen', async () => {
  const { parts, press } = await setup()
  await shareFile(parts, 'p', { places: true })
  expect(said(await press(PHOTO))).toEqual(CHANGED)
  expect(await press(PHOTO)).toEqual(new Map())
})

test('a file that went to the trash since gets no link, and neither does what cannot have one', async () => {
  const { d, press } = await setup()
  await d.library.commit([{ e: 'file', id: 'a', g: 'trash', v: 1 }])
  expect([...(await press(FILE)).keys()]).toEqual([keyOf(FILE)])
  await d.library.sync()
  const node = d.library.view().nodes.get('a')
  expect(node?.sharedAt).toBe(null)
})

test('a photo whose copy was stored again since gets its link at the first press', async () => {
  let made = ''
  const { parts, press, opens } = await setup(async parts => {
    made = await createShare(parts, { kind: 'folder', target: 'top', places: true })
  })
  await endShare(parts, made)
  expect(await press(PHOTO)).toEqual(new Map())
  expect(await opens(PHOTO)).toBe(true)
})
