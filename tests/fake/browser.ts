import type { App } from '../../src/app/app'
import type { SiteProvider } from '../../src/backends/site/agent'
import type { Op } from '../../src/domain/ops'
import type { Platform, PlatformErrorCode } from '../../src/platform/port'
import type { FakeDeviceState, Member } from './platform'
import type { FakeServerState } from './server'

import { openContent } from '../../src/backends/open'
import { GOOGLE_DRIVE } from '../../src/backends/site/google'
import { ONEDRIVE } from '../../src/backends/site/onedrive'
import { createClock, newWriterId } from '../../src/domain/clock'
import { FORMAT_VERSION, segmentPath } from '../../src/domain/ops'
import { kindOf, SNIFF_BYTES } from '../../src/domain/sniff'
import { FKN_BACKEND, isFile, PACK_MIME } from '../../src/domain/types'
import { encodeSegment } from '../../src/library/codec'
import { openMedia } from '../../src/transfer/media'
import { browserMemoryProvider, createBrowserFrames } from './frames-browser'
import { mountWidget, prepareWidget } from './packages-browser'
import { createFakePlatform } from './platform'
import { createFakeServer, sealedSize } from './server'

const DEFAULT_ACCOUNT = 'tester'
const SEED_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

/** `count` files at the root, `file-00001.txt` and up, as one log segment of a writer of their own. */
const seedOps = (count: number, now: number): { writer: string, ops: Op[] } => {
  const writer = newWriterId()
  const clock = createClock(writer)
  const ops: Op[] = []
  for (let index = 1; index <= count; index++) {
    const id = `seed-${index}`
    const contentId = `seed-c-${index}`
    const s = () => clock.next(now)
    ops.push(
      { s: s(), e: 'content', id: contentId, g: 'blob', v: { size: index, mime: 'text/plain', key: SEED_KEY } },
      { s: s(), e: 'file', id, g: 'born', v: now },
      { s: s(), e: 'file', id, g: 'name', v: `file-${String(index).padStart(5, '0')}.txt` },
      { s: s(), e: 'file', id, g: 'parent', v: null },
      { s: s(), e: 'file', id, g: 'body', v: { contentId, modifiedAt: now - index * 1_000 } },
    )
  }
  return { writer, ops }
}

/** `parents` folders at the root, `folder-0001` and up, each holding `children` folders, as one log segment. */
const folderOps = (parents: number, children: number, now: number): { writer: string, ops: Op[] } => {
  const writer = newWriterId()
  const clock = createClock(writer)
  const ops: Op[] = []
  const folder = (id: string, name: string, parentId: string | null) => {
    const s = () => clock.next(now)
    ops.push(
      { s: s(), e: 'folder', id, g: 'born', v: now },
      { s: s(), e: 'folder', id, g: 'name', v: name },
      { s: s(), e: 'folder', id, g: 'parent', v: parentId },
    )
  }
  for (let parent = 1; parent <= parents; parent++) {
    const id = `seed-folder-${parent}`
    folder(id, `folder-${String(parent).padStart(4, '0')}`, null)
    for (let child = 1; child <= children; child++) {
      folder(`${id}-${child}`, `inner-${String(parent).padStart(4, '0')}-${String(child).padStart(3, '0')}`, id)
    }
  }
  return { writer, ops }
}

/** One file at the root over a stored object, as the ops an upload of it commits. */
const fileOps = (name: string, object: { url: string, size: number, key: string, mime: string }, now: number): { writer: string, ops: Op[] } => {
  const writer = newWriterId()
  const clock = createClock(writer)
  const s = () => clock.next(now)
  const id = crypto.randomUUID()
  const contentId = crypto.randomUUID()
  const { url, size, key, mime } = object
  return {
    writer,
    ops: [
      { s: s(), e: 'content', id: contentId, g: 'blob', v: { size, mime, key } },
      { s: s(), e: 'content', id: contentId, g: 'replica', k: FKN_BACKEND, v: { locator: url, encrypted: true, storedSize: sealedSize(size) } },
      { s: s(), e: 'file', id, g: 'born', v: now },
      { s: s(), e: 'file', id, g: 'name', v: name },
      { s: s(), e: 'file', id, g: 'parent', v: null },
      { s: s(), e: 'file', id, g: 'body', v: { contentId, modifiedAt: now } },
    ],
  }
}

export type SeedPhotos = {
  /** `YYYY-MM-DD`, newest first. The photos spread over them evenly, newest first, each taken around noon UTC. */
  days: string[]
  /** How many of the newest photos open as a real picture of their own; the rest share them. 3 by default. */
  originals?: number
}

type Stored = { url: string, key: string, size: number }

const SIZES: Array<[number, number]> = [[4000, 3000], [3000, 4000], [4000, 2250], [3000, 3000], [6000, 2000], [2250, 4000]]
const CAMERAS = ['Pixel 8', 'iPhone 15', undefined]
const PICTURES = 24

/** A small picture of one colour with a darker band, as a WebP or PNG, and its colour. */
const draw = async (width: number, height: number, index: number, type: string) => {
  const rgb = [(index * 97 + 60) % 256, (index * 53 + 120) % 256, (index * 31 + 180) % 256]
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
  context.fillStyle = `rgb(${rgb.join(' ')})`
  context.fillRect(0, 0, width, height)
  context.fillStyle = 'rgb(0 0 0 / 0.3)'
  context.fillRect(0, Math.round(height * 0.66), width, height)
  const blob = await canvas.convertToBlob({ type })
  return { blob, tint: `#${rgb.map(value => value.toString(16).padStart(2, '0')).join('')}` }
}

/**
 * `count` photos under a root `Photos` folder, `photo-00001.png` and up, newest first, as one log segment: each with
 * media, and thumbs in one real pack of drawn pictures. Every photo opens as one of the few real originals.
 */
const PHOTOS_FOLDER = 'seed-photos-folder'

const photoOps = (count: number, options: SeedPhotos, pack: Stored & { slices: Array<{ offset: number, length: number, tint: string }> }, originals: Array<Stored & { width: number, height: number }>, now: number) => {
  const writer = newWriterId()
  const clock = createClock(writer)
  const s = () => clock.next(now)
  const packId = `seed-pack-${crypto.randomUUID()}`
  const ops: Op[] = [
    { s: s(), e: 'folder', id: PHOTOS_FOLDER, g: 'born', v: now },
    { s: s(), e: 'folder', id: PHOTOS_FOLDER, g: 'name', v: 'Photos' },
    { s: s(), e: 'folder', id: PHOTOS_FOLDER, g: 'parent', v: null },
    { s: s(), e: 'content', id: packId, g: 'blob', v: { size: pack.size, mime: PACK_MIME, key: pack.key } },
    { s: s(), e: 'content', id: packId, g: 'replica', k: FKN_BACKEND, v: { locator: pack.url, encrypted: true, storedSize: sealedSize(pack.size) } },
  ]
  for (let index = 0; index < count; index++) {
    const id = `seed-photo-${index + 1}`
    const contentId = `seed-photo-c-${index + 1}`
    const day = options.days[Math.floor((index * options.days.length) / count)] as string
    const original = originals[index % originals.length] as Stored & { width: number, height: number }
    const [width, height] = index < originals.length ? [original.width, original.height] : SIZES[index % SIZES.length] as [number, number]
    const camera = CAMERAS[index % CAMERAS.length]
    const slice = pack.slices[index % pack.slices.length] as { offset: number, length: number, tint: string }
    const takenAt = Date.parse(`${day}T12:00:00Z`) - index * 1_000
    ops.push(
      { s: s(), e: 'content', id: contentId, g: 'blob', v: { size: original.size, mime: 'image/png', key: original.key } },
      { s: s(), e: 'content', id: contentId, g: 'replica', k: FKN_BACKEND, v: { locator: original.url, encrypted: true, storedSize: sealedSize(original.size) } },
      { s: s(), e: 'content', id: contentId, g: 'media', v: { kind: 'image', takenAt, zone: 0, width, height, ...(camera ? { camera } : {}) } },
      { s: s(), e: 'content', id: contentId, g: 'thumbs', v: { grid: { pack: packId, offset: slice.offset, length: slice.length }, tint: slice.tint } },
      { s: s(), e: 'file', id, g: 'born', v: now },
      { s: s(), e: 'file', id, g: 'name', v: `photo-${String(index + 1).padStart(5, '0')}.png` },
      { s: s(), e: 'file', id, g: 'parent', v: PHOTOS_FOLDER },
      { s: s(), e: 'file', id, g: 'body', v: { contentId, modifiedAt: takenAt } },
    )
  }
  return { writer, ops }
}

const randomKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Serves the file named `name` in the running app through the media route, and answers its url. */
const openNamed = async (name: string): Promise<string> => {
  const session = (globalThis as unknown as { __driveApp?: App }).__driveApp?.state().session
  const view = session?.library.view()
  const node = [...view?.nodes.values() ?? []].find(each => isFile(each) && each.name === name)
  const content = node && isFile(node) ? view?.contents.get(node.contentId) : undefined
  if (!session || !content) throw new Error(`No file named ${name}`)
  const source = await openContent(session.backends(), content)
  const head = new Uint8Array(await new Response(source.read(0, Math.min(SNIFF_BYTES, source.size))).arrayBuffer())
  const kind = kindOf(name, source.size, head)
  if (!('mime' in kind)) throw new Error(`${name} is not shown inline`)
  return (await openMedia(source, kind.mime)).url
}

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

const openDb = (): Promise<IDBDatabase> => {
  const req = indexedDB.open('drive-fake', 1)
  req.onupgradeneeded = () => req.result.createObjectStore('state')
  return request(req)
}

const store = (db: IDBDatabase, mode: IDBTransactionMode) => db.transaction('state', mode).objectStore('state')

/**
 * The services the test build knows: the memory service, which `tests/e2e/server.mjs` serves under `/__site/`, and
 * Google Drive and OneDrive as they ship, whose hosts the e2e routes answer with their mocks.
 */
export const PROVIDERS: ReadonlyMap<string, SiteProvider> = new Map([
  ['memory', browserMemoryProvider()],
  [GOOGLE_DRIVE.id, GOOGLE_DRIVE],
  [ONEDRIVE.id, ONEDRIVE],
])

export const createBrowserPlatform = async (): Promise<Platform> => {
  const db = await openDb()
  const serverState = await request<FakeServerState | undefined>(store(db, 'readonly').get('server'))
  const deviceState = await request<FakeDeviceState | undefined>(store(db, 'readonly').get('device'))
  const server = createFakeServer({
    state: serverState,
    persist: async state => {
      await request(store(db, 'readwrite').put(state, 'server'))
    },
  })
  const sites = createBrowserFrames()
  const device = createFakePlatform(server, {
    frames: sites.frames,
    packages: { mount: mountWidget, prepareWidget },
    account: deviceState ? deviceState.account : DEFAULT_ACCOUNT,
    lastAccount: deviceState?.lastAccount,
    locked: deviceState?.locked,
    persist: async state => {
      await request(store(db, 'readwrite').put(state, 'device'))
    },
  })
  const current = () => device.currentAccount() ?? DEFAULT_ACCOUNT
  const writeSegment = async ({ writer, ops }: { writer: string, ops: Op[] }) => {
    const data = await encodeSegment({ v: FORMAT_VERSION, ops })
    server.account(current()).files.set(segmentPath(writer, 1), { data, updatedAt: server.stamp(), retired: false })
    await server.save()
  }
  Object.assign(globalThis, {
    __driveFake: {
      ...sites.controls,
      signIn: device.signIn,
      signOut: device.signOut,
      switchAccount: device.switchAccount,
      setLocked: device.setLocked,
      setRetired: (path: string) => server.setRetired(current(), path),
      setQuotaLimit: server.setQuotaLimit,
      setObjectCap: server.setObjectCap,
      setHourlyCreates: server.setHourlyCreates,
      failNext: (member: Member, code: PlatformErrorCode) => device.failNext(member, code),
      hold: device.hold,
      held: device.held,
      advance: server.advance,
      filePaths: () => server.filePaths(current()),
      objectUrls: () => server.objectUrls(current()),
      /** Loses a stored object behind the app's back, as a failing storage would. */
      dropObject: async (url: string) => {
        server.state.objects.delete(url)
        await server.save()
      },
      seed: (count: number) => writeSegment(seedOps(count, server.time())),
      seedFolders: (parents: number, children: number) => writeSegment(folderOps(parents, children, server.time())),
      /** A file at the root over a synthetic object whose bytes are `headHex`, then `offset % 251`. */
      seedSynthetic: async (name: string, size: number, headHex: string, counted = true) => {
        const key = randomKey()
        const head = Uint8Array.from(headHex.match(/../g) ?? [], pair => parseInt(pair, 16))
        const url = await server.seedObject({ owner: current(), size, key, head, counted })
        await writeSegment(fileOps(name, { url, size, key, mime: 'application/octet-stream' }, server.time()))
      },
      openMedia: openNamed,
      seedPhotos: async (count: number, options: SeedPhotos) => {
        const put = async (blob: Blob): Promise<Stored> => {
          const stored = await device.objects.put(blob)
          return { url: stored.url, key: stored.key, size: stored.size }
        }
        const pictures = await Promise.all(Array.from({ length: PICTURES }, (_, index) => draw(48, 36, index, 'image/webp')))
        const slices: Array<{ offset: number, length: number, tint: string }> = []
        let offset = 0
        for (const picture of pictures) {
          slices.push({ offset, length: picture.blob.size, tint: picture.tint })
          offset += picture.blob.size
        }
        const pack = { ...await put(new Blob(pictures.map(picture => picture.blob))), slices }
        const originals = await Promise.all(Array.from({ length: options.originals ?? 3 }, async (_, index) => {
          const [width, height] = [64 + index * 16, 48]
          return { ...await put((await draw(width, height, index * 7, 'image/png')).blob), width, height }
        }))
        await writeSegment(photoOps(count, options, pack, originals, server.time()))
      },
    },
  })
  const background = (globalThis as { __background?: Platform['background'] }).__background
  return background ? { ...device, background } : device
}
