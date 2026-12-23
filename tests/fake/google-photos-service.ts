// Google Photos' hosts in front of the account of google-service.ts, as one pure function from a request to an answer. Its
// answers have the shapes the real service was recorded with: nested arrays, and fields under numbers.
import type { GoogleService, MockRequest, MockResponse } from './google-service'

import { createHash } from 'node:crypto'

export const PHOTOS = 'https://photos.google.com'
export const PICTURES = 'https://photos.fife.usercontent.google.com'
export const DOWNLOADS = 'https://video-downloads.googleusercontent.com'
const ABOUT = 'https://www.google.com/photos/about/'

/** Names the account in the app's page, which nothing may read out of it. */
export const EMAIL = 'person@example.test'

export type SeedPhoto = {
  name: string
  bytes: Uint8Array
  takenAt: number
  /** Minutes east of UTC. */
  zone?: number
  width?: number
  height?: number
  durationMs?: number
  live?: true
  favorite?: true
  archived?: true
  /** Still on its way from another device. */
  partial?: true
  /** Listed, with no address to download it at. */
  withheld?: true
}

type Photo = SeedPhoto & { key: string }

const digest = (text: string) => createHash('sha256').update(text).digest('base64url')

export type GooglePhotosOptions = {
  /** Items a listing answers per page, whatever was asked. */
  pageSize?: number
  /** Answers an empty page, with a cursor, before every page after the first. */
  gaps?: boolean
  /** Answers the last of a page again on the next one, as when the listing moves between two calls. */
  overlaps?: boolean
  /** Whether the file host honours `Range`, which the real one does not: there every answer is the whole file. */
  ranges?: boolean
}

export const createGooglePhotos = (google: GoogleService, options: GooglePhotosOptions = {}) => {
  const { pageSize = 3, gaps = false, overlaps = false, ranges = false } = options
  const photos = new Map<string, Photo>()
  const albums = new Map<string, { key: string, title: string, keys: string[] }>()
  let generation = 0
  const state = {
    /** The RPC of every call that reached the service, in order. */
    calls: [] as string[],
    /** How often the app's page was loaded. */
    pages: 0,
    /** What the next API requests answer in place of themselves: an HTTP status each. */
    statuses: [] as number[],
    /** The status code the next call is refused with inside its answer. */
    refusal: null as number | null,
    /** No host answers at all, as with the network gone. */
    offline: false,
    /** What the picture and file hosts answer in place of a picture or a file, such as 503 while Google is busy. */
    fileStatus: null as number | null,
    /** The keys of the files the file host never answers for. */
    stalled: new Set<string>(),
    /** How many requests it left unanswered. */
    unanswered: 0,
    /** Awaited before each picture is answered. */
    onPicture: null as null | (() => void | Promise<void>),
  }

  const answer = (status: number, body: Uint8Array | string | null = null, headers: Record<string, string> = {}): MockResponse =>
    ({ status, headers, cookies: [], body })

  const token = () => `at-${generation}:${digest(`at-${generation}`).slice(0, 12)}`
  const pictureOf = (photo: Photo) => `${PICTURES}/pw/${digest(`picture ${photo.key}`)}`
  const downloadOf = (photo: Photo) => `${DOWNLOADS}/${digest(`download ${photo.key}`)}`

  const page = () => {
    state.pages++
    const config = { oPEP7c: EMAIL, FdrFJe: '-123', cfb2h: 'boq_photosuiserver_1', eptZe: '/_/PhotosUi/', SNlM0e: token(), Dbw5Ud: null }
    // As Google writes it, `=` and `<` come escaped inside the strings.
    const text = JSON.stringify(config).replace(/=/g, '\\u003d').replace(/</g, '\\u003c')
    return answer(200, `<!doctype html><html><body><script>window.WIZ_global_data = ${text};</script><div id="gb"><a role="button" aria-expanded="false" href="https://accounts.google.com/SignOutOptions?hl=en"><img class="gbii" alt=""></a></div></body></html>`, { 'content-type': 'text/html; charset=utf-8' })
  }

  const itemOf = (photo: Photo) => [
    photo.key,
    [pictureOf(photo), photo.width ?? 0, photo.height ?? 0, null, null, null, null, null, [null, null, 1], [photo.bytes.byteLength]],
    photo.takenAt,
    digest(`dedup ${photo.key}`).slice(0, 28),
    (photo.zone ?? 0) * 60_000,
    photo.takenAt + 1_000,
    null,
    [[1], [2], [3], [28, false, true]],
    2,
    null,
    null,
    null,
    photo.partial ? [20] : null,
    photo.archived ?? false,
    53_246,
    {
      ...(photo.durationMs === undefined ? {} : { 76647426: [photo.durationMs, null, photo.width ?? 0, photo.height ?? 0] }),
      ...(photo.live ? { 146008172: [1, 2_900, null, `${DOWNLOADS}/${digest(`live ${photo.key}`)}`] } : {}),
      163238866: [photo.favorite ?? false],
    },
  ]

  /** One page of `all` from `cursor`, and the cursor after it. */
  const paged = <T>(all: readonly T[], cursor: unknown): [T[] | null, string | null] => {
    const [, kind = 'page', from = '0'] = /^(gap|page)-(\d+)$/.exec(typeof cursor === 'string' ? cursor : '') ?? []
    const start = Number(from)
    if (kind === 'gap') return [null, `page-${start}`]
    const next = start + pageSize < all.length ? `${gaps ? 'gap' : 'page'}-${start + pageSize}` : null
    return [all.slice(overlaps ? Math.max(0, start - 1) : start, start + pageSize), next]
  }

  const newestFirst = (a: Photo, b: Photo) => b.takenAt - a.takenAt
  const known = (key: unknown) => photos.get(String(key))

  const rpcs: Record<string, (input: unknown[]) => unknown> = {
    lcxiM: ([cursor, , , , , source]) => {
      const [items, next] = paged([...photos.values()].filter(photo => source === 3 || !photo.archived === (source === 1)).sort(newestFirst), cursor)
      return [items?.map(itemOf) ?? null, next, '100000000020']
    },
    Z5xsfc: ([cursor]) => {
      if (albums.size === 0) return []
      const [found, next] = paged([...albums.values()], cursor)
      return [found?.map(album => {
        const cover = known(album.keys[0])
        return [album.key, [cover ? pictureOf(cover) : null, 0, 0], null, null, null, null, ['owner'], [[3], [4]], { 72930366: [1, album.title, [0, 0], album.keys.length, null, null, [1]] }]
      }) ?? null, next]
    },
    snAcKc: ([key, cursor]) => {
      const album = albums.get(String(key))
      if (!album) return undefined
      const [keys, next] = paged(album.keys, cursor)
      return [null, keys?.flatMap(each => known(each) ?? []).map(itemOf) ?? null, next, [album.key, album.title]]
    },
    EWgK9e: ([[[keys]]]: any) => [[null, (keys as [string][]).flatMap(([key]) => known(key) ?? []).map(photo =>
      [photo.key, [null, null, '', photo.name, null, null, photo.takenAt, 0, photo.takenAt + 1_000, photo.bytes.byteLength, 100]])]],
    pLFTfd: ([[key]]: any) => {
      const photo = known(key)
      return photo ? [photo.withheld ? null : downloadOf(photo)] : undefined
    },
  }

  const batch = (request: MockRequest, url: URL): MockResponse => {
    const json = { 'content-type': 'application/json; charset=utf-8' }
    const sent = new URLSearchParams(new TextDecoder().decode(request.body ?? new Uint8Array()))
    const status = state.statuses.shift()
    if (status !== undefined) return answer(status, '', json)
    if (request.method !== 'POST') return answer(405, null, json)
    const query = (name: string) => url.searchParams.get(name)
    if (!google.signedIn(request) || sent.get('at') !== token() || query('f.sid') !== '-123' || query('bl') !== 'boq_photosuiserver_1' || query('rt') !== 'c') {
      return answer(400, `)]}'\n\n105\n[["er",null,null,null,null,400,null,null,null,9]]\n`, json)
    }
    const [[[rpc, text]]] = JSON.parse(sent.get('f.req') ?? '') as [[[string, string]]]
    const run = rpcs[rpc]
    if (!run || query('rpcids') !== rpc) return answer(400, null, json)
    state.calls.push(rpc)
    const refusal = state.refusal
    state.refusal = null
    const value = refusal === null ? run(JSON.parse(text) as unknown[]) : undefined
    const envelope = value === undefined
      ? ['wrb.fr', rpc, null, null, null, [refusal ?? 5], 'generic']
      : ['wrb.fr', rpc, JSON.stringify(value), null, null, null, 'generic']
    const chunks = [[envelope], [['di', 57], ['af.httprm', 56, '123', 9]], [['e', 4, null, null, 1234]]].map(each => JSON.stringify(each))
    return answer(200, `)]}'\n\n${chunks.map(chunk => `${chunk.length}\n${chunk}\n`).join('')}`, json)
  }

  // Readable by the app's own page alone, which the answer names whoever asks.
  const picture = async (request: MockRequest, url: URL): Promise<MockResponse> => {
    await state.onPicture?.()
    const headers = { 'access-control-allow-origin': PHOTOS, 'access-control-allow-credentials': 'true' }
    const [, path = '', width, height] = /^(.*)=w(\d+)-h(\d+)-k-no$/.exec(`${url.origin}${url.pathname}`) ?? []
    const photo = [...photos.values()].find(each => pictureOf(each) === path)
    if (state.fileStatus !== null) return answer(state.fileStatus, null, headers)
    if (!google.signedIn(request)) return answer(403, null, headers)
    if (!photo) return answer(400, null, headers)
    return answer(200, new TextEncoder().encode(`${photo.name} at ${width}x${height}`), { ...headers, 'content-type': 'image/webp' })
  }

  const download = async (request: MockRequest, url: URL): Promise<MockResponse> => {
    if (state.fileStatus !== null) return answer(state.fileStatus)
    const photo = [...photos.values()].find(each => downloadOf(each) === url.href)
    if (!photo) return answer(404)
    if (state.stalled.has(photo.key)) {
      state.unanswered++
      return new Promise(() => {})
    }
    const size = photo.bytes.byteLength
    const range = ranges ? /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '') : null
    if (!range) return answer(200, photo.bytes, { 'content-type': 'application/octet-stream', 'content-length': String(size) })
    const [start, end] = [Number(range[1]), Math.min(Number(range[2]), size - 1)]
    return answer(206, photo.bytes.slice(start, end + 1), { 'content-type': 'application/octet-stream', 'content-length': String(end + 1 - start), 'content-range': `bytes ${start}-${end}/${size}` })
  }

  const handle = async (request: MockRequest): Promise<MockResponse> => {
    if (state.offline) throw new TypeError('Failed to fetch')
    const url = new URL(request.url)
    if (url.origin === PICTURES) return picture(request, url)
    if (url.origin === DOWNLOADS) return download(request, url)
    if (url.href === ABOUT) return answer(200, '<title>Google Photos</title>', { 'content-type': 'text/html; charset=utf-8' })
    if (url.origin !== PHOTOS) return google.handle(request)
    if (url.pathname === '/_/PhotosUi/data/batchexecute') return batch(request, url)
    if (url.pathname !== '/') return answer(404)
    return google.signedIn(request) ? page() : answer(302, null, { location: ABOUT })
  }

  return {
    handle,
    state,
    /** Makes the token of every page loaded so far too old. */
    rotate: () => {
      generation++
    },
    add: (photo: SeedPhoto) => {
      const key = `AF1Qip${digest(`photo-${photos.size}`).slice(0, 38)}`
      photos.set(key, { ...photo, key })
      return key
    },
    album: (title: string, keys: string[]) => {
      const key = `AF1Qip${digest(`album-${albums.size}`).slice(0, 38)}`
      albums.set(key, { key, title, keys })
      return key
    },
  }
}

export type GooglePhotosService = ReturnType<typeof createGooglePhotos>
