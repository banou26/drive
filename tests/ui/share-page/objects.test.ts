// A link's manifest and pack come from a link anyone can make, so the share page refuses one too large before reading
// it, and a manifest that is not one, or not of the link's kind, is not valid.
import type { StoredBlob } from '../../../src/platform/port'
import type { Objects } from '../../../src/ui/share-page/objects'

import { expect, test } from 'vite-plus/test'

import { encodeManifest } from '../../../src/domain/share-manifest'
import { errorCode } from '../../../src/platform/port'
import { loadManifest, MAX_SEALED, readSealed } from '../../../src/ui/share-page/objects'
import { album, trip } from './manifest'

const REF = { locator: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000009', key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' }

const holding = (size: number, bytes = new Uint8Array(0)) => {
  let read = false
  const blob = {
    size,
    arrayBuffer: async () => {
      read = true
      return bytes.slice().buffer
    },
  } as unknown as StoredBlob
  return { objects: { get: async () => blob } as unknown as Objects, read: () => read }
}

test('an object over the limit is refused unread', async () => {
  const store = holding(MAX_SEALED + 1)
  const failure = await readSealed(store.objects, REF).catch((error: unknown) => error)
  expect(errorCode(failure)).toBe('invalid')
  expect(store.read()).toBe(false)
  const fits = holding(3, new Uint8Array([1, 2, 3]))
  expect(await readSealed(fits.objects, REF)).toEqual(new Uint8Array([1, 2, 3]))
})

test('a manifest of the link\'s kind loads, and anything else is not valid', async () => {
  const bytes = encodeManifest(trip())
  expect(await loadManifest(holding(bytes.length, bytes).objects, { ...REF, name: null, kind: 'folder' })).toEqual(trip())
  for (const [stored, kind] of [[bytes, 'album'], [encodeManifest(album([])), 'folder'], [new Uint8Array([137, 80, 78, 71]), 'folder']] as const) {
    const failure = await loadManifest(holding(stored.length, stored).objects, { ...REF, name: null, kind }).catch((error: unknown) => error)
    expect(errorCode(failure)).toBe('invalid')
  }
})
