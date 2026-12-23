// The import reads a person's whole photo library through an API nobody documents. It must follow every page, survive the
// page's tokens growing old, tell a signed-out account from a busy service and both from a photo that cannot be had, and
// never change anything there or carry the account's address out of the page.
import type { PhotoAlbum, PhotoItem } from '../../../src/backends/site/protocol'
import type { GooglePhotosOptions } from '../../fake/google-photos-service'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { GOOGLE_PHOTOS } from '../../../src/backends/site/google-photos'
import { createSeen, createSiteSession } from '../../../src/backends/site/session'
import { isPageLost } from '../../../src/backends/site/protocol'
import { concat, readAll } from '../../../src/crypto/bytes'
import { createFakeFrames } from '../../fake/frames'
import { createGooglePhotos, EMAIL } from '../../fake/google-photos-service'
import { ACCOUNTS, createGoogleService } from '../../fake/google-service'
import { manualTimers, mount, until } from './rig'

const MIB = 1_048_576
const DAY = 86_400_000
const NOON = Date.UTC(2025, 5, 2, 12)
const PING = 2_000
const DEADLINE = 60_000

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const text = (value: string) => new TextEncoder().encode(value)

/** The fake library behind node frames, and one session over it, signed in unless `signedIn` is false. */
const photosRig = async (options: { service?: GooglePhotosOptions, signedIn?: boolean } = {}) => {
  const google = createGoogleService()
  const photos = createGooglePhotos(google, options.service)
  const fake = createFakeFrames({ network: photos.handle })
  if (options.signedIn !== false) await fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  const timers = manualTimers()
  const session = createSiteSession({
    frames: fake.frames,
    mount,
    provider: GOOGLE_PHOTOS,
    config: { jar: 'persistent', folder: '' },
    seen: createSeen(true),
    schedule: timers.schedule,
  })
  closers.push(() => {
    session.close()
    fake.closeAll()
  })
  return { google, photos, fake, session, timers }
}

/** Every item of a listing, following its cursors, and how many pages it took. */
const all = async (page: (cursor: string | null) => Promise<{ items: PhotoItem[], next: string | null }>) => {
  const items: PhotoItem[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const answer = await page(cursor)
    items.push(...answer.items)
    cursor = answer.next
    pages++
  } while (cursor)
  return { items, pages }
}

const patterned = (size: number, seed = 0) => Uint8Array.from({ length: size }, (_, index) => (index * 31 + seed) & 255)
const same = (a: Uint8Array | undefined, b: Uint8Array) => a !== undefined && Buffer.from(a).equals(Buffer.from(b))

const seedDays = (photos: ReturnType<typeof createGooglePhotos>, count: number) =>
  Array.from({ length: count }, (_, day) => photos.add({ name: `IMG_${day}.jpg`, bytes: text(`photo ${day}`), takenAt: NOON - day * DAY, width: 40, height: 30 }))

describe('the library', () => {
  test('lists every item newest first across its pages, going on past the empty ones Google answers in between', async () => {
    const { photos, session } = await photosRig({ service: { pageSize: 3, gaps: true } })
    const keys = seedDays(photos, 8)
    const { items, pages } = await all(cursor => session.call('timeline', [cursor]))
    expect(items.map(item => item.key)).toEqual(keys)
    expect(pages).toBe(5)
  })

  test('tells photos, videos, live photos and favorites apart, with their size, time and zone', async () => {
    const { photos, session } = await photosRig({ service: { pageSize: 10 } })
    const base = { bytes: text('x'), width: 4032, height: 3024 }
    photos.add({ ...base, name: 'a.jpg', takenAt: NOON, zone: -300, favorite: true })
    photos.add({ ...base, name: 'b.mp4', takenAt: NOON - DAY, zone: 540, durationMs: 22_932 })
    photos.add({ ...base, name: 'c.heic', takenAt: NOON - 2 * DAY, live: true })
    const { items } = await session.call('timeline', [null])
    const common = { key: expect.any(String), width: 4032, height: 3024, picture: expect.stringContaining('https://photos.fife.usercontent.google.com/pw/') }
    expect(items).toEqual([
      { ...common, takenAt: NOON, zone: -300, favorite: true },
      { ...common, takenAt: NOON - DAY, zone: 540, durationMs: 22_932 },
      { ...common, takenAt: NOON - 2 * DAY, zone: 0, live: true },
    ])
  })

  test('leaves out what is archived and what has not finished uploading', async () => {
    const { photos, session } = await photosRig()
    const shown = photos.add({ name: 'a.jpg', bytes: text('a'), takenAt: NOON })
    photos.add({ name: 'b.jpg', bytes: text('b'), takenAt: NOON, archived: true })
    photos.add({ name: 'c.jpg', bytes: text('c'), takenAt: NOON, partial: true })
    expect((await session.call('timeline', [null])).items.map(item => item.key)).toEqual([shown])
  })

  test('an empty library has no items and no albums', async () => {
    const { session } = await photosRig()
    expect(await session.call('timeline', [null])).toEqual({ items: [], next: null })
    expect(await session.call('albums', [null])).toEqual({ albums: [], next: null })
  })

  test('albums come with their title, count and cover, and each lists its own items', async () => {
    const { photos, session } = await photosRig({ service: { pageSize: 2 } })
    const keys = seedDays(photos, 5)
    photos.album('Lisbon', keys.slice(0, 3))
    photos.album('Empty', [])
    photos.album('Kyoto', keys.slice(3))
    const albums: PhotoAlbum[] = []
    for (let cursor: string | null = null, first = true; first || cursor; first = false) {
      const answer: { albums: PhotoAlbum[], next: string | null } = await session.call('albums', [cursor])
      albums.push(...answer.albums)
      cursor = answer.next
    }
    expect(albums.map(({ title, count, picture }) => [title, count, picture === null])).toEqual([['Lisbon', 3, false], ['Empty', 0, true], ['Kyoto', 2, false]])
    const { items } = await all(cursor => session.call('album', [albums[0]?.key ?? '', cursor]))
    expect(items.map(item => item.key)).toEqual(keys.slice(0, 3))
  })

  test('names and sizes are asked for many items at once', async () => {
    const { photos, session } = await photosRig()
    const keys = seedDays(photos, 4)
    photos.state.calls = []
    expect(await session.call('details', [keys])).toEqual(keys.map((key, day) => ({ key, name: `IMG_${day}.jpg`, size: `photo ${day}`.length })))
    expect(photos.state.calls).toEqual(['EWgK9e'])
  })
})

describe('bytes', () => {
  test('a picture is fetched in the size asked for, and nothing is asked of any host but Google Photos\' own for pictures', async () => {
    const { google, photos, session } = await photosRig()
    seedDays(photos, 1)
    const [item] = (await session.call('timeline', [null])).items
    expect(new TextDecoder().decode(await session.call('picture', [item?.picture ?? '', 512, 384]))).toBe('IMG_0.jpg at 512x384')
    for (const bad of ['http://photos.fife.usercontent.google.com/pw/x', 'https://evil.example.com/pw/x', 'https://photos.fife.usercontent.google.com.evil.com/pw/x', 'nonsense']) {
      await expect(session.call('picture', [bad, 1, 1]), bad).rejects.toMatchObject({ code: 'unavailable' })
    }
    // Every request to a host that is not Google Photos' reaches the account's own fake, which logs it.
    expect(google.state.log).toEqual(['POST accounts.google.com/signin'])
  })

  test.for([false, true])('files are read whole and at once through their own host, which honours ranges: %s', async ranges => {
    const { photos, fake, session } = await photosRig({ service: { ranges } })
    const files = [3 * MIB + 7, MIB, 0].map((size, index) => patterned(size, index))
    const keys = files.map(bytes => photos.add({ name: 'a.mp4', bytes, takenAt: NOON, durationMs: 1 }))
    const read = await Promise.all(keys.map(key => readAll(session.read(key, 0, Infinity))))
    expect(read.map((bytes, index) => same(bytes, files[index] as Uint8Array))).toEqual([true, true, true])
    expect(fake.origins()).toEqual(['https://photos.google.com', 'https://video-downloads.googleusercontent.com'])
  })

  test.for([[503, 'busy'], [429, 'busy'], [404, 'unavailable']] as const)('a picture or file host that answers %s rejects %s, in its own words', async ([status, code]) => {
    const { photos, session } = await photosRig()
    const [key = ''] = seedDays(photos, 1)
    const [item] = (await session.call('timeline', [null])).items
    photos.state.fileStatus = status
    await expect(session.call('picture', [item?.picture ?? '', 1, 1])).rejects.toMatchObject({ code, message: expect.stringContaining(String(status)) })
    await expect(readAll(session.read(key, 0, Infinity))).rejects.toMatchObject({ code, message: `The file address answered ${status}.` })
    expect(session.status()).toBe('ready')
    photos.state.fileStatus = null
    expect(await readAll(session.read(key, 0, Infinity))).toEqual(text('photo 0'))
  })

  /** Two files whose first chunk was read, and one the host never answers for, whose pull alone is waiting. */
  const stalling = async () => {
    const rig = await photosRig()
    const { photos, session, timers } = rig
    const add = (bytes: Uint8Array) => photos.add({ name: 'a.mp4', bytes, takenAt: NOON, durationMs: 1 })
    const files = [patterned(8 * MIB, 1), patterned(8 * MIB, 2)]
    const readers = files.map(bytes => session.read(add(bytes), 0, Infinity).getReader())
    const parts = await Promise.all(readers.map(async reader => [(await reader.read()).value as Uint8Array]))
    const rest = () => Promise.all(readers.map(async (reader, index) => {
      const own = parts[index] as Uint8Array[]
      for (let next = await reader.read(); !next.done; next = await reader.read()) own.push(next.value)
      return same(concat(own), files[index] as Uint8Array)
    }))
    const stuck = add(patterned(MIB, 3))
    photos.state.stalled.add(stuck)
    const failure = readAll(session.read(stuck, 0, Infinity)).then(() => null, (error: unknown) => error)
    expect(await until(() => photos.state.unanswered === 1 && timers.live().filter(timer => timer.ms === DEADLINE).length === 1)).toBe(true)
    return { ...rig, rest, stuck, failure }
  }

  test('a file that stops arriving ends alone: the others on its page arrive whole, and the page goes on', async () => {
    const { photos, fake, session, timers, rest, stuck, failure } = await stalling()
    timers.fire(DEADLINE)
    expect(await rest()).toEqual([true, true])
    const error = await failure
    expect([(error as { code?: unknown }).code, isPageLost(error)]).toEqual(['unavailable', false])
    photos.state.stalled.clear()
    expect(same(await readAll(session.read(stuck, 0, Infinity)), patterned(MIB, 3))).toBe(true)
    expect(fake.counts.attaches).toBe(2)
  })

  test('an address on any other host is refused before anything is asked of it', () => {
    const url = GOOGLE_PHOTOS.reader?.url
    const good = 'https://video-downloads.googleusercontent.com/abc'
    expect(url?.({ url: good })).toBe(good)
    for (const bad of ['http://video-downloads.googleusercontent.com/abc', 'https://lh3.googleusercontent.com/abc', 'https://video-downloads.googleusercontent.com.evil.com/abc', '', undefined]) {
      expect(() => url?.({ url: bad }), String(bad)).toThrow('Google Photos gave an address it does not keep files at.')
    }
  })

  test('an item Google Photos does not know, or gives no address for, is not found', async () => {
    const { photos, session } = await photosRig()
    await expect(readAll(session.read('AF1Qipnothing', 0, Infinity))).rejects.toMatchObject({ code: 'not-found' })
    const withheld = photos.add({ name: 'a.jpg', bytes: text('a'), takenAt: NOON, withheld: true })
    expect(await session.call('locate', [withheld])).toBe(null)
    await expect(readAll(session.read(withheld, 0, Infinity))).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('the session', () => {
  test('tokens that grew old are read again once, and the call goes on', async () => {
    const { photos, session } = await photosRig()
    seedDays(photos, 1)
    await session.call('timeline', [null])
    photos.rotate()
    expect((await session.call('timeline', [null])).items).toHaveLength(1)
    expect(photos.state.pages).toBe(2)
  })

  test('a refusal that new tokens do not cure is unavailable, not a loop', async () => {
    const { photos, session } = await photosRig()
    photos.state.statuses = [400, 400, 400, 400]
    await expect(session.call('timeline', [null])).rejects.toMatchObject({ code: 'unavailable' })
    expect(photos.state.statuses).toHaveLength(2)
    expect(session.status()).toBe('ready')
  })

  test('an account signed out at Google reads signed out, before the first call or after some', async () => {
    const out = await photosRig({ signedIn: false })
    await expect(out.session.call('timeline', [null])).rejects.toMatchObject({ code: 'signed-out' })
    expect(out.session.status()).toBe('signed-out')

    const later = await photosRig()
    await later.session.call('timeline', [null])
    later.google.signOut()
    await expect(later.session.call('timeline', [null])).rejects.toMatchObject({ code: 'signed-out' })
    expect(later.session.status()).toBe('signed-out')

    const refused = await photosRig()
    refused.photos.state.refusal = 16
    await expect(refused.session.call('timeline', [null])).rejects.toMatchObject({ code: 'signed-out' })
  })

  test.for([[429, null], [503, null], [null, 8], [null, 14]] as const)('a busy service is busy and stays signed in: HTTP %s, code %s', async ([status, refusal]) => {
    const { photos, session } = await photosRig()
    await session.call('timeline', [null])
    if (status !== null) photos.state.statuses = [status]
    photos.state.refusal = refusal
    await expect(session.call('timeline', [null])).rejects.toMatchObject({ code: 'busy' })
    expect(session.status()).toBe('ready')
  })

  test('a refusal that is about the item alone is not busy', async () => {
    const { photos, session } = await photosRig()
    for (const [refusal, code] of [[7, 'denied'], [3, 'unavailable']] as const) {
      photos.state.refusal = refusal
      await expect(session.call('timeline', [null])).rejects.toMatchObject({ code })
    }
  })

  test('with the network gone it is busy, before the page was read or after, and goes on once it is back', async () => {
    const { photos, session } = await photosRig()
    photos.state.offline = true
    await expect(session.call('timeline', [null])).rejects.toMatchObject({ code: 'busy' })
    expect(session.status()).toBe('unknown')
    photos.state.offline = false
    await session.call('timeline', [null])
    photos.state.offline = true
    await expect(session.call('timeline', [null])).rejects.toMatchObject({ code: 'busy' })
    photos.state.offline = false
    expect(await session.call('timeline', [null])).toEqual({ items: [], next: null })
  })

  test('the person is told it is for importing', async () => {
    const { fake, session } = await photosRig()
    const reasons: string[] = []
    const { attach } = fake.frames
    fake.frames.attach = async options => {
      const page = await attach(options)
      return { ...page, allow: reason => {
        reasons.push(reason)
        return page.allow(reason)
      } }
    }
    await session.call('timeline', [null])
    expect(reasons).toEqual(['Import your photos from Google Photos'])
  })
})

test('it only ever reads, and never carries the account\'s address out of the page', async () => {
  const { photos, session } = await photosRig()
  const keys = seedDays(photos, 2)
  const album = photos.album('Lisbon', keys)
  const [key = ''] = keys
  const answers = [
    await session.call('whoami', []),
    await session.call('timeline', [null]),
    await session.call('albums', [null]),
    await session.call('album', [album, null]),
    await session.call('details', [keys]),
    await session.call('locate', [key]),
  ]
  for (const op of ['remove', 'begin', 'copy', 'list'] as const) {
    await expect((session.call as (op: string, args: unknown[]) => Promise<unknown>)(op, [key])).rejects.toMatchObject({ code: 'unavailable', message: `No operation ${op}.` })
  }
  expect([...new Set(photos.state.calls)].sort()).toEqual(['EWgK9e', 'Z5xsfc', 'lcxiM', 'pLFTfd', 'snAcKc'])
  expect(JSON.stringify(answers)).not.toContain(EMAIL)
})
