// The import page and the uploads engine both read a person's Google Photos through this source. Whatever Google answers
// in the middle, they must get usable names, whole files and one of a few codes to act on, a long visit must not ask for
// the same things again or fill the page's memory, and nothing of one account may be left when another signs in.
import type { PhotoAlbum } from '../../src/backends/site/protocol'
import type { Seen } from '../../src/backends/site/session'
import type { GooglePhoto, GooglePhotos } from '../../src/app/google-photos'
import type { GooglePhotosOptions, SeedPhoto } from '../fake/google-photos-service'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { albumNames, createGooglePhotos } from '../../src/app/google-photos'
import { createSeen } from '../../src/backends/site/session'
import { validName } from '../../src/domain/name'
import { platformError } from '../../src/platform/port'
import { mount, until } from '../backends/site/rig'
import { createFakeFrames } from '../fake/frames'
import { createGooglePhotos as createPhotosService } from '../fake/google-photos-service'
import { ACCOUNTS, createGoogleService } from '../fake/google-service'

const MIB = 1_048_576
const DAY = 86_400_000
const NOON = Date.UTC(2025, 5, 2, 12)

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
  vi.unstubAllGlobals()
})

/** The fake library behind node frames and the source over it, on a device signed in before unless `signedIn` is false. */
const setup = async (options: { service?: GooglePhotosOptions, signedIn?: boolean, seen?: Seen } = {}) => {
  const google = createGoogleService()
  const photos = createPhotosService(google, options.service)
  const fake = createFakeFrames({ network: photos.handle, signedIn: () => fake.cookies('photos.google.com').SID !== undefined })
  const signIn = () => fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  if (options.signedIn !== false) await signIn()
  const source = createGooglePhotos({ frames: fake.frames, mount, seen: options.seen ?? createSeen(options.signedIn !== false) })
  closers.push(() => {
    source.close()
    fake.closeAll()
  })
  const add = (photo: Partial<SeedPhoto> = {}) => photos.add({ name: 'a.jpg', bytes: new Uint8Array([1]), takenAt: NOON, ...photo })
  return { google, photos, fake, source, signIn, add }
}

const live = () => new AbortController().signal

/** Every photo of the library or of `album`, page after page. */
const all = async (source: GooglePhotos, album?: string) => {
  const found: GooglePhoto[] = []
  for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
    const answer = await source.page(cursor, album)
    found.push(...answer.photos)
    cursor = answer.next
  }
  return found
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as Error & { code: unknown })

describe('signing in', () => {
  test('on a device never signed in, making the source loads the frame code and attaches nothing until the sign-in', async () => {
    const { fake, source, signIn, add } = await setup({ signedIn: false })
    add()
    expect([fake.counts.warms, source.status()]).toEqual([1, 'signed-out'])
    for (const call of [source.page(null), source.albums(), source.picture('x', live()), source.file('x', live(), () => {})]) {
      expect(await failure(call)).toMatchObject({ code: 'signed-out' })
    }
    expect(fake.counts.attaches).toBe(0)
    await signIn()
    expect(await source.signIn()).toBe('authed')
    expect([source.status(), (await source.page(null)).photos.length]).toEqual(['ready', 1])
  })

  test('another account can sign in: the jar is signed out of Google, and nothing of the first is left', async () => {
    const seen = createSeen(true)
    const { google, photos, fake, source, signIn, add } = await setup({ seen })
    add()
    const [first] = (await source.page(null)).photos
    await source.albums()
    await source.picture(first?.picture ?? '', live())
    await source.useAnother()
    expect([source.status(), seen.get(), fake.open(), fake.cookies('accounts.google.com')]).toEqual(['signed-out', null, 0, {}])
    expect(await failure(source.page(null))).toMatchObject({ code: 'signed-out' })

    google.state.account = 'somebody-else'
    await signIn()
    photos.state.calls = []
    let pictures = 0
    photos.state.onPicture = () => { pictures++ }
    expect(await source.signIn()).toBe('authed')
    await source.page(null)
    await source.albums()
    await source.picture(first?.picture ?? '', live())
    expect([photos.state.calls, pictures]).toEqual([['lcxiM', 'EWgK9e', 'Z5xsfc'], 1])
  })

  test('a jar that did not sign out leaves the source as it was, its page too, and that is what is told, signed out or not', async () => {
    const { google, fake, source, add } = await setup()
    add()
    await source.page(null)
    const refused = { code: 'unavailable', message: 'The jar did not take it.' }
    fake.frames.signOut = () => Promise.reject(platformError('unavailable', refused.message))
    expect(await failure(source.useAnother())).toMatchObject(refused)
    expect([source.status(), fake.open(), (await source.page(null)).photos.length]).toEqual(['ready', 1, 1])
    google.signOut()
    await failure(source.albums())
    expect(source.status()).toBe('signed-out')
    expect(await failure(source.useAnother())).toMatchObject(refused)
  })
})

describe('listing', () => {
  test('every photo comes with its size and a name Drive accepts, made of its date and kind where Google gives none', async () => {
    const { source, add } = await setup({ service: { pageSize: 2, gaps: true } })
    add({ name: 'IMG_1.jpg', bytes: new Uint8Array(3), favorite: true })
    add({ name: ' trip/12:08\n.jpg ', takenAt: NOON - DAY })
    add({ name: '', takenAt: NOON - 2 * DAY, zone: 540 })
    add({ name: ' ', takenAt: NOON - 3 * DAY + 1_999, zone: -300, durationMs: 5_000 })
    add({ name: `${'x'.repeat(300)}.jpg`, takenAt: NOON - 4 * DAY })
    const photos = await all(source)
    expect(photos.map(photo => photo.name)).toEqual([
      'IMG_1.jpg', 'trip_12:08_.jpg', 'Photo 2025-05-31 21.00.00.jpg', 'Video 2025-05-30 07.00.01.mp4', 'x'.repeat(255),
    ])
    expect(photos.every(photo => validName(photo.name) === photo.name)).toBe(true)
    expect(photos[0]).toMatchObject({ key: expect.any(String), takenAt: NOON, size: 3, favorite: true })
  })

  test('an album lists its own photos', async () => {
    const { photos, source, add } = await setup({ service: { pageSize: 2 } })
    const keys = [0, 1, 2, 3].map(day => add({ name: `${day}.jpg`, takenAt: NOON - day * DAY }))
    const album = photos.album('Lisbon', keys.slice(1))
    expect((await all(source, album)).map(photo => photo.name)).toEqual(['1.jpg', '2.jpg', '3.jpg'])
    expect(await all(source)).toHaveLength(4)
  })

  test('what was listed is not asked for again, and what failed is', async () => {
    const { photos, source, add } = await setup({ service: { pageSize: 1 } })
    const keys = [add(), add({ takenAt: NOON - DAY })]
    const album = photos.album('Lisbon', keys)
    photos.album('Kyoto', keys)
    photos.state.statuses = [503]
    expect(await failure(source.page(null))).toMatchObject({ code: 'busy' })
    const listed = [await all(source), await all(source, album), await source.albums()]
    photos.state.calls = []
    expect([await all(source), await all(source, album), await source.albums()]).toEqual(listed)
    expect(photos.state.calls).toEqual([])
  })

  test('what was listed outlives a sign-out at Google, and not the next sign-in, which may be to another account', async () => {
    const { google, photos, source, signIn, add } = await setup()
    add()
    const [photo] = (await source.page(null)).photos
    await source.picture(photo?.picture ?? '', live())
    google.signOut()
    expect(await failure(source.albums())).toMatchObject({ code: 'signed-out' })
    expect((await source.page(null)).photos).toEqual([photo])
    const told: number[] = []
    source.subscribe(() => void source.page(null).then(({ photos: listed }) => told.push(listed.length)))
    add()
    await signIn()
    expect(await source.signIn()).toBe('authed')
    expect((await source.page(null)).photos).toHaveLength(2)
    await until(() => told.length > 0)
    expect(told).toEqual([2])
    photos.state.fileStatus = 503
    expect(await failure(source.picture(photo?.picture ?? '', live()))).toMatchObject({ code: 'busy' })
  })

  test('a sign-in that ends while the source still reads ready forgets it too, and one that opened no window does not', async () => {
    const { fake, source, signIn, add } = await setup()
    add()
    await source.page(null)
    add()
    fake.nextSignIn('blocked')
    expect([await source.signIn(), (await source.page(null)).photos.length]).toEqual(['blocked', 1])
    await signIn()
    expect([source.status(), await source.signIn(), (await source.page(null)).photos.length]).toEqual(['ready', 'authed', 2])
  })

  test('albums come from every page, each once, with the name of the Drive album they go into', async () => {
    const { photos, source, add } = await setup({ service: { pageSize: 2, gaps: true, overlaps: true } })
    const keys = [add()]
    for (const title of ['Paris', '', 'Paris', '12/2024', 'Rome']) photos.album(title, keys)
    const albums = await source.albums()
    expect(albums.map(album => album.title)).toEqual(['Paris', '', 'Paris', '12/2024', 'Rome'])
    expect(albums.map(album => album.name).sort()).toEqual(['12_2024', 'Paris', 'Paris 2', 'Rome', 'Untitled'])
  })
})

describe('the names of Drive albums', () => {
  const album = (key: string, title: string): PhotoAlbum => ({ key, title, count: 1, picture: null })
  const named = (...albums: PhotoAlbum[]) => Object.fromEntries(albumNames(albums))

  test('are Google\'s titles made valid, and Untitled for a blank one', () => {
    expect(named(album('a', 'Paris '), album('b', 'Wedding 12/08/2019'), album('c', ''), album('d', ' \n')))
      .toEqual({ a: 'Paris', b: 'Wedding 12_08_2019', c: 'Untitled', d: 'Untitled 2' })
  })

  test('are told apart in the order of the keys, whatever the listing\'s, and never take the title of another album', () => {
    const albums = [album('c', 'Paris'), album('a', 'Paris'), album('b', 'Paris '), album('d', 'Paris 2')]
    const names = { a: 'Paris', b: 'Paris 3', c: 'Paris 4', d: 'Paris 2' }
    expect(named(...albums)).toEqual(names)
    expect(named(...albums.toReversed())).toEqual(names)
  })

  test('stay valid when the title is as long as a name can be', () => {
    const names = Object.values(named(...['a', 'b', 'c'].map(key => album(key, 'x'.repeat(300)))))
    expect(new Set(names).size).toBe(3)
    expect(names.every(name => validName(name) === name)).toBe(true)
  })
})

describe('pictures', () => {
  test('six are asked for at a time, and one given up before its turn is never asked for', async () => {
    const { photos, source, add } = await setup()
    for (let index = 0; index < 10; index++) add({ name: `${index}.jpg`, takenAt: NOON - index })
    const listed = await all(source)
    const releases: Array<() => void> = []
    photos.state.onPicture = () => new Promise<void>(resolve => void releases.push(resolve))
    const given = new AbortController()
    const asked = listed.map((photo, index) => source.picture(photo.picture, index >= 6 && index < 9 ? given.signal : live()).then(
      bytes => new TextDecoder().decode(bytes), (error: unknown) => (error as Error).name))
    expect(await until(() => releases.length === 6)).toBe(true)
    await until(() => releases.length > 6, 50)
    expect(releases).toHaveLength(6)
    given.abort()
    for (const release of releases) release()
    expect(await until(() => releases.length === 7)).toBe(true)
    releases.at(-1)?.()
    expect(await Promise.all(asked)).toEqual([
      ...[0, 1, 2, 3, 4, 5].map(index => `${index}.jpg at 512x512`), 'AbortError', 'AbortError', 'AbortError', '9.jpg at 512x512',
    ])
    expect(releases).toHaveLength(7)
  })

  test('one that fails gives its turn to the next', async () => {
    const { photos, source, add } = await setup()
    add()
    const [photo] = await all(source)
    photos.state.fileStatus = 503
    const failed = await Promise.all(Array.from({ length: 13 }, () => failure(source.picture(photo?.picture ?? '', live()))))
    expect(failed.map(error => error?.code)).toEqual(Array.from({ length: 13 }, () => 'busy'))
  })

  test('the last 300 are kept', async () => {
    const { photos, source, add } = await setup({ service: { pageSize: 400 } })
    for (let index = 0; index < 301; index++) add({ takenAt: NOON - index })
    const addresses = (await all(source)).map(photo => photo.picture)
    let asked = 0
    photos.state.onPicture = () => { asked++ }
    const ask = (address = '') => source.picture(address, live())
    for (const address of addresses.slice(0, 300)) await ask(address)
    await ask(addresses[0])
    expect(asked).toBe(300)
    await ask(addresses[300])
    await ask(addresses[1])
    expect(asked).toBe(301)
    await ask(addresses[0])
    expect(asked).toBe(302)
  })
})

describe('files', () => {
  const patterned = (size: number, head: number[] = []) => {
    const bytes = Uint8Array.from({ length: size }, (_, index) => (index * 31 + (index >> 16)) & 255)
    bytes.set(head)
    return bytes
  }
  const text = (value: string) => Array.from(value, char => char.charCodeAt(0))

  test('a large one arrives whole, telling how far it is, and is folded away every 8 MiB', async () => {
    const { source, add } = await setup()
    const bytes = patterned(20 * MIB + 5, [0, 0, 0, 20, ...text('ftypisom')])
    const key = add({ bytes, durationMs: 1 })
    const made: number[] = []
    vi.stubGlobal('Blob', class extends Blob {
      constructor(parts: BlobPart[] = [], options?: BlobPropertyBag) {
        super(parts, options)
        made.push(parts.reduce((sum, part) => sum + (part instanceof Uint8Array ? part.byteLength : 0), 0))
      }
    })
    const loaded: number[] = []
    const file = await source.file(key, live(), value => loaded.push(value))
    expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true)
    expect([file.type, loaded.at(-1)]).toEqual(['video/mp4', bytes.byteLength])
    expect(loaded).toEqual([...loaded].sort((a, b) => a - b))
    expect(made).toEqual([8 * MIB, 8 * MIB, 4 * MIB + 5])
  })

  test.for([
    ['image/jpeg', [0xff, 0xd8, 0xff, 0xe0]],
    ['image/heic', [0, 0, 0, 24, ...text('ftypheic'), 0, 0, 0, 0, ...text('mif1heic')]],
    ['video/mp4', [0, 0, 0, 20, ...text('ftypqt  ')]],
    ['', [1, 2, 3]],
  ] as const)('the type %s is told from the bytes, as the host names none', async ([type, head]) => {
    const { source, add } = await setup()
    const file = await source.file(add({ bytes: patterned(300, [...head]) }), live(), () => {})
    expect([file.type, file.size]).toEqual([type, 300])
  })

  test('one is asked for once, and what went wrong is told as it was', async () => {
    const { google, photos, source, add } = await setup()
    const key = add()
    photos.state.fileStatus = 503
    expect(await failure(source.file(key, live(), () => {}))).toMatchObject({ code: 'busy' })
    photos.state.fileStatus = 404
    expect(await failure(source.file(key, live(), () => {}))).toMatchObject({ code: 'unavailable' })
    expect(photos.state.calls).toEqual(['pLFTfd', 'pLFTfd'])
    photos.state.fileStatus = null
    expect(await failure(source.file('AF1Qipnothing', live(), () => {}))).toMatchObject({ code: 'not-found' })
    google.signOut()
    expect(await failure(source.file(key, live(), () => {}))).toMatchObject({ code: 'signed-out' })
    expect(source.status()).toBe('signed-out')
  })

  test('one given up rejects with the reason, and the next still arrives', async () => {
    const { photos, source, add } = await setup()
    const [stuck, next] = [add(), add()]
    photos.state.stalled.add(stuck)
    const abort = new AbortController()
    const waiting = failure(source.file(stuck, abort.signal, () => {}))
    expect(await until(() => photos.state.unanswered === 1)).toBe(true)
    abort.abort()
    expect(await waiting).toBe(abort.signal.reason)
    expect((await source.file(next, live(), () => {})).size).toBe(1)
  })
})

test('Google not reached, or its page not attached, is busy, whatever was asked', async () => {
  const { photos, fake, source, add } = await setup()
  const key = add()
  const calls = () => [source.page(null), source.albums(), source.file(key, live(), () => {})]
  const { attach } = fake.frames
  fake.frames.attach = () => Promise.reject(platformError('unavailable', 'frame: the relay is gone'))
  for (const call of calls()) expect(await failure(call)).toMatchObject({ code: 'busy' })
  fake.frames.attach = attach
  photos.state.offline = true
  for (const call of calls()) expect(await failure(call)).toMatchObject({ code: 'busy' })
  photos.state.offline = false
  expect((await source.page(null)).photos).toHaveLength(1)
})

test('a rejection always has a code, even for what has none', async () => {
  const { fake, source } = await setup()
  fake.frames.attach = () => Promise.reject(new TypeError('No reason given.'))
  const error = await failure(source.page(null))
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ code: 'unavailable', message: 'No reason given.' })
})
