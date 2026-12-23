import type { Share } from '../../src/domain/types'
import type { Device } from './photo-rig'
import type { storageWorld } from './storage-rig'

import { decodeManifest } from '../../src/domain/share-manifest'
import { FKN_BACKEND } from '../../src/domain/types'
import { createFakePlatform } from '../fake/platform'
import { folder } from '../library/helpers'
import { replicaOn } from './storage-rig'

type World = ReturnType<typeof storageWorld>

/** The bytes a signed-out device reads with `locator` and `key`, or `null` when they do not open. */
export const openAnonymously = async (w: World, locator: string, key: string): Promise<Uint8Array | null> => {
  const objects = createFakePlatform(w.server, { account: null }).objects
  return objects.get(locator, key).then(blob => blob.arrayBuffer()).then(buffer => new Uint8Array(buffer), () => null)
}

export const textAnonymously = async (w: World, locator: string, key: string) => {
  const bytes = await openAnonymously(w, locator, key)
  return bytes && new TextDecoder().decode(bytes)
}

export const manifestOf = async (w: World, share: Share) => {
  const bytes = await openAnonymously(w, share.manifest.locator, share.manifest.key)
  return bytes && decodeManifest(bytes)
}

const MOST_ASKS = 500
const MOST_LOOKS = 20_000

/** Gives up on a link that is made over and over, which would never leave a timer the time to end the test. */
export const shareParts = (w: World, d: Device) => {
  let [asks, looks] = [0, 0]
  const counted = <T>(ask: () => Promise<T>) => (++asks > MOST_ASKS ? Promise.reject(new Error('This never ends.')) : ask())
  const library = {
    ...d.library,
    view: () => {
      if (++looks > MOST_LOOKS) throw new Error('This never ends.')
      return d.library.view()
    },
    sync: () => counted(() => d.library.sync()),
    commit: (...args: Parameters<typeof d.library.commit>) => counted(() => d.library.commit(...args)),
  }
  return { ...d.parts, library, now: w.server.time }
}

/** `top` (Trip) holding `a` and `sub` (Day 1), which holds `b`; each file's text is its id repeated. */
export const tripTree = async (d: Device, on: string[] = [FKN_BACKEND]) => {
  await d.library.commit([...folder('top', 'Trip'), ...folder('sub', 'Day 1', 'top')])
  await d.addFile('a', 'a.txt', 'aaa', on, 'top')
  await d.addFile('b', 'b.txt', 'bbb', on, 'sub')
}

export const fknOf = (d: Device, contentId: string) => replicaOn(d.library, contentId, FKN_BACKEND)

/** The `[locator, key]` a link to the content hands out now. */
export const pairOf = (d: Device, contentId: string) => {
  const replica = fknOf(d, contentId)
  const content = d.library.view().contents.get(contentId)
  return replica && content ? [replica.locator, replica.key ?? content.key] as const : null
}
