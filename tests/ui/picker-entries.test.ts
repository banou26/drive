// A row is all the person sees of a link before another app gets it, so it has to say what that link opens, and not what
// the folder holds by now.
import type { Entry } from '../../src/ui/picker/entries'

import { expect, test } from 'vite-plus/test'

import { createPicking } from '../../src/app/picking'
import { FKN_BACKEND } from '../../src/domain/types'
import { createShare } from '../../src/transfer/collection-share'
import { shareFile } from '../../src/transfer/reshare'
import { entriesOf, factsOf } from '../../src/ui/picker/entries'
import { addPhoto } from '../transfer/photo-rig'
import { tripTree } from '../transfer/share-rig'
import { storageWorld } from '../transfer/storage-rig'

const NOW = 1_700_000_000_000
const PLACE: [number, number] = [35.6586, 139.7454]

const setup = async () => {
  const w = storageWorld()
  const d = await w.device()
  await tripTree(d)
  return { d, parts: { ...d.parts, now: () => NOW } }
}

const names = (entries: Entry[]) => entries.map(entry => entry.name)

test('a search finds albums beside folders and files, in whatever case', async () => {
  const { d } = await setup()
  await d.library.commit([
    { e: 'album', id: 'al', g: 'info', v: { name: 'Day trips', createdAt: 1 } }, { e: 'album', id: 'other', g: 'info', v: { name: 'Harbours', createdAt: 2 } },
  ])
  await d.addFile('c', 'day.txt', 'ccc', [FKN_BACKEND], 'top')
  expect(names(entriesOf(d.library.view(), 'recent', ' dAy', NOW))).toEqual(['Day trips', 'Day 1', 'day.txt'])
  expect(names(entriesOf(d.library.view(), 'albums', '', NOW))).toEqual(['Harbours', 'Day trips'])
})

test('a folder that is gone lists what its sections show', async () => {
  const { d } = await setup()
  expect(names(entriesOf(d.library.view(), { folder: 'top' }, '', NOW))).toEqual(['Day 1', 'a.txt'])
  await d.library.commit([{ e: 'folder', id: 'top', g: 'trash', v: 1 }])
  await d.addFile('c', 'c.txt', 'ccc', [FKN_BACKEND])
  expect(names(entriesOf(d.library.view(), { folder: 'top' }, '', NOW))).toEqual(['c.txt'])
})

test('a folder with a link tells what the link opens, and a photo whether its link includes places', async () => {
  const { d, parts } = await setup()
  await addPhoto(d, 'p', Uint8Array.of(1, 2, 3), { media: { kind: 'image', takenAt: 5, width: 1, height: 1, place: PLACE } })
  const facts = (place: Parameters<typeof entriesOf>[1], name: string) => {
    const view = d.library.view()
    return factsOf(view, entriesOf(view, place, '', NOW).find(entry => entry.name === name)!, null)
  }
  expect([facts({ folder: null }, 'Trip'), facts('recent', 'p.png')]).toEqual([['Folder'], [expect.stringMatching(/^Files · 3 B · /)]])
  await createShare(parts, { kind: 'folder', target: 'top' })
  await d.addFile('c', 'c.txt', 'ccc', [FKN_BACKEND], 'top')
  expect(facts({ folder: null }, 'Trip')).toEqual(['Shared', expect.stringMatching(/^2 items · .*2023/)])
  await d.library.commit([{ e: 'folder', id: 'top', g: 'name', v: 'December' }])
  expect(facts({ folder: null }, 'December')[0]).toBe('Shared as Trip')
  await shareFile(parts, 'p', { places: true })
  expect(facts('recent', 'p.png')).toEqual(['Shared', 'Includes places', expect.stringMatching(/^Files · 3 B · /)])
})

test('what can have no link says why, and nothing else', async () => {
  const { d } = await setup()
  const view = d.library.view()
  expect(factsOf(view, entriesOf(view, { folder: null }, '', NOW)[0]!, 'elsewhere')).toEqual(['Not on FKN Storage'])
})
