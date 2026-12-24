// The picker hands links to whatever app shows it. An item gets one only when it has none that opens, so what is there
// already has to be found, and a page that is left has to stop making more.
import type { Item, Link } from '../../src/app/attaching'
import type { LibraryView } from '../../src/domain/types'
import type { Device } from '../transfer/photo-rig'

import { afterEach, expect, test, vi } from 'vite-plus/test'

import { keyOf, linkOf, linkTo, refusalOf } from '../../src/app/attaching'
import { createPicking } from '../../src/app/picking'
import { parseShare } from '../../src/domain/share-codec'
import { FKN_BACKEND, SHARE_MAX_FILES } from '../../src/domain/types'
import { shareFile } from '../../src/transfer/reshare'
import { textAnonymously, tripTree } from '../transfer/share-rig'
import { dav, storageWorld } from '../transfer/storage-rig'

const FILE: Item = { kind: 'file', target: 'a' }
const TRIP: Item = { kind: 'folder', target: 'top' }
const DAY: Item = { kind: 'folder', target: 'sub' }

const closers: Array<() => void> = []
afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const emptyFolder = (d: Device, id: string) =>
  d.library.commit([{ e: 'folder', id, g: 'born', v: 1 }, { e: 'folder', id, g: 'name', v: id }, { e: 'folder', id, g: 'parent', v: null }])

const setup = async () => {
  const w = storageWorld()
  const d: Device = await w.device()
  await tripTree(d)
  const { library, makeLinks, close } = createPicking({ platform: d.platform, account: { name: 'alice' } as never, flushDelay: 0 })
  closers.push(close)
  await library.sync()
  const stop = new AbortController()
  const onProgress = vi.fn()
  return {
    w, d, stop, onProgress, library,
    make: (...items: Item[]) => makeLinks(items, { places: false, signal: stop.signal, onProgress }),
    link: (item: Item) => linkTo(library.view(), item),
  }
}

const textOf = ({ url }: Link, w: Awaited<ReturnType<typeof setup>>['w']) => {
  const { pathname, hash } = new URL(url)
  const { locator, key } = parseShare(pathname, hash)!
  return textAnonymously(w, locator, key)
}

test('what was picked gets links that open for anyone, each with its whole name', async () => {
  const { w, make, link, onProgress } = await setup()
  expect(await make(FILE, TRIP)).toEqual(new Map())
  expect([link(FILE)?.title, link(TRIP)?.title]).toEqual(['a.txt', 'Trip'])
  expect(new URL(link(FILE)!.url).origin).toBe('https://drive.fkn.app')
  expect(await textOf(link(FILE)!, w)).toBe('aaa')
  expect(JSON.parse((await textOf(link(TRIP)!, w))!)).toMatchObject({ kind: 'folder', name: 'Trip', files: [{ name: 'a.txt' }, { name: 'b.txt' }] })
  expect(onProgress.mock.calls.map(([done, total]) => [done, total])).toEqual(expect.arrayContaining([[0, 2], [1, 2]]))
})

test('a single one tells of its files, not of itself', async () => {
  const { make, onProgress } = await setup()
  await make(TRIP)
  expect(onProgress.mock.calls.every(([, total]) => total !== 1)).toBe(true)
})

test('links are made one after the other, and none any more once the page is left', async () => {
  const { d, stop, make, link } = await setup()
  const release = d.platform.hold('objects.put')
  const making = make(TRIP, DAY)
  await vi.waitFor(() => expect(d.platform.held('objects.put')).toBe(1))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(d.platform.held('objects.put')).toBe(1)
  stop.abort()
  release()
  expect(await making).toEqual(new Map())
  expect([link(TRIP) !== null, link(DAY) !== null]).toEqual([true, false])
})

test('a link that is there already is given as it is, though more is in the folder by now', async () => {
  const { d, library, make, link } = await setup()
  await make(TRIP)
  const first = link(TRIP)
  await d.addFile('c', 'c.txt', 'ccc', [FKN_BACKEND], 'top')
  await library.sync()
  expect(await make(TRIP)).toEqual(new Map())
  expect(link(TRIP)).toEqual(first)
})

test('one that is being stopped is no link any more', async () => {
  const { library, make, link } = await setup()
  await make(TRIP)
  const first = link(TRIP)
  await library.commit([{ e: 'share', id: linkOf(library.view(), TRIP)!.id, g: 'ending', v: true }])
  expect(link(TRIP)).toBe(null)
  await make(TRIP)
  expect(link(TRIP)?.url).not.toBe(first?.url)
})

test('a file whose copy on FKN is gone counts as one without a link', async () => {
  const { library, make, link } = await setup()
  await make(FILE)
  await library.commit([{ e: 'content', id: 'c-a', g: 'replica', k: FKN_BACKEND, v: null }])
  expect(link(FILE)).toBe(null)
  // Nothing is left here to make a new one of, which has to be said.
  expect([...(await make(FILE)).keys()]).toEqual([keyOf(FILE)])
})

test('one that cannot be made is named, and the others are made', async () => {
  const { d, library, make, link } = await setup()
  await emptyFolder(d, 'none')
  await library.sync()
  const none: Item = { kind: 'folder', target: 'none' }
  expect([...(await make(none, FILE)).keys()]).toEqual([keyOf(none)])
  expect([link(none), link(FILE)]).toEqual([null, { url: expect.any(String), title: 'a.txt' }])
})

test('a new link needs everything on FKN storage, and one that is there needs nothing', async () => {
  const { w, d } = await setup()
  const box = await d.storage.add(dav('Box', false))
  await emptyFolder(d, 'none')
  await d.addFile('far', 'far.txt', 'far', [box])
  await d.addFile('both', 'both.txt', 'both', [FKN_BACKEND, box])
  const refused = (kind: Item['kind'], target: string) => refusalOf(d.library.view(), { kind, target })
  expect([refused('file', 'a'), refused('file', 'both'), refused('file', 'far')]).toEqual([null, null, 'elsewhere'])
  expect([refused('folder', 'top'), refused('folder', 'none'), refused('album', 'gone'), refused('file', 'gone')]).toEqual([null, 'empty', 'empty', 'empty'])
  await d.library.commit([{ e: 'file', id: 'far', g: 'parent', v: 'sub' }])
  expect(refused('folder', 'top')).toBe('elsewhere')

  // Drive's own page reaches that storage, and stores a copy that is the link's alone.
  await d.storage.setPrimary(box)
  await shareFile({ ...d.parts, now: w.server.time }, 'far')
  expect([refused('file', 'far'), refused('folder', 'top')]).toEqual([null, 'elsewhere'])
  expect(await textOf(linkTo(d.library.view(), { kind: 'file', target: 'far' })!, w)).toBe('far')
  await d.library.commit([{ e: 'folder', id: 'sub', g: 'trash', v: 1 }])
  expect([refused('file', 'far'), refused('folder', 'sub'), refused('folder', 'top')]).toEqual(['empty', 'empty', null])
})

test('a folder of more files than a link can list is refused', async () => {
  const { library } = await setup()
  const view = library.view()
  const filled = (count: number): LibraryView => {
    const file = view.nodes.get('a')!
    return { ...view, nodes: new Map([...view.nodes, ...Array.from({ length: count }, (_, index) => [`x${index}`, { ...file, id: `x${index}`, parentId: 'sub' }] as const)]) }
  }
  // b.txt is there already.
  expect([refusalOf(filled(SHARE_MAX_FILES - 1), DAY), refusalOf(filled(SHARE_MAX_FILES), DAY)]).toEqual([null, 'too-many'])
})
