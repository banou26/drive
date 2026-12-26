import type { SiteAgent, SiteProvider } from './agent'
import type { PhotoItem } from './protocol'

import { ACCOUNT_PICTURE } from './google'
import { siteError } from './protocol'

/**
 * The agent in an empty page at photos.google.com. It only reads, through the web API Google Photos' own app calls: one
 * RPC per POST to its `batchexecute`, with the tokens the app's page carries. The pictures of a grid are fetched here. A
 * file's own bytes sit on another host, which answers only its own pages and always with the whole file, so `locate`
 * names their address for the reader to read from start to end.
 */
export const googlePhotosAgent: SiteAgent = port => {
  type Failure = { code: string, message: string }
  type Tokens = { at: string, session: string, build: string, path: string }

  const PHOTOS = 'https://photos.google.com'
  const PICTURES = 'https://photos.fife.usercontent.google.com'
  const ITEMS_PER_PAGE = 500
  const ALBUMS_PER_PAGE = 100
  // What the library shows, without the archive.
  const LIBRARY = 1
  const PARTIAL_UPLOAD = 20
  const VIDEO = '76647426'
  const LIVE = '146008172'
  const FAVORITE = '163238866'
  const ALBUM = '72930366'

  const failure = (code: string, message: string): Failure => ({ code, message })
  const signedOut = () => failure('signed-out', 'Google Photos is signed out.')
  const unavailable = (message: string) => failure('unavailable', message)
  const unreachable = () => failure('busy', 'Google Photos could not be reached.')
  const refuseBusy = ({ status }: Response) => {
    if (status === 429 || status >= 500) throw failure('busy', `Google Photos is busy (${status}).`)
  }

  let tokens: Promise<Tokens> | null = null

  const home = (redirect: RequestRedirect) => fetch(`${PHOTOS}/`, { credentials: 'include', redirect })

  const loadTokens = async (): Promise<Tokens> => {
    let response: Response
    try {
      response = await home('follow')
    } catch {
      // Signed out it redirects to another host, which this page cannot read, so that fails the request.
      const probe = await home('manual').catch(() => null)
      throw probe?.type === 'opaqueredirect' ? signedOut() : unreachable()
    }
    refuseBusy(response)
    if (!response.ok || new URL(response.url).host !== 'photos.google.com') throw signedOut()
    const html = await response.text()
    const field = (name: string) => {
      const found = new RegExp(`"${name}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(html)
      return found?.[1] ? JSON.parse(found[1]) as string : ''
    }
    const read = { at: field('SNlM0e'), session: field('FdrFJe'), build: field('cfb2h'), path: field('eptZe') }
    if (!read.at) throw signedOut()
    if (!read.session || !read.build || !read.path.startsWith('/')) throw unavailable('Google Photos answered a page Drive does not read.')
    return read
  }

  const tokensOf = () => {
    if (tokens) return tokens
    const loading = loadTokens()
    tokens = loading
    loading.catch(() => {
      if (tokens === loading) tokens = null
    })
    return loading
  }

  const refusal = (status: unknown): Failure => {
    if (status === 16) return signedOut()
    if (status === 5) return failure('not-found', 'Google Photos does not know this item.')
    if (status === 7) return failure('denied', 'Google Photos refused this item.')
    if (status === 8 || status === 14) return failure('busy', 'Google Photos is busy.')
    return unavailable('Google Photos answered something Drive does not read.')
  }

  const call = async (rpc: string, input: unknown, again = true): Promise<unknown> => {
    const { at, session, build, path } = await tokensOf()
    const query = new URLSearchParams({ rpcids: rpc, 'source-path': '/', 'f.sid': session, bl: build, pageId: 'none', rt: 'c' })
    const body = new URLSearchParams({ 'f.req': JSON.stringify([[[rpc, JSON.stringify(input), null, 'generic']]]), at })
    let response: Response
    try {
      response = await fetch(`${PHOTOS}${path}data/batchexecute?${query}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body.toString(),
      })
    } catch {
      throw unreachable()
    }
    refuseBusy(response)
    if (!response.ok) {
      if (!again) throw unavailable(`Google Photos answered ${response.status}.`)
      // The page's tokens grow old; reading it again also tells a session that ended.
      tokens = null
      return call(rpc, input, false)
    }
    const line = (await response.text()).split('\n').find(each => each.includes('"wrb.fr"'))
    const envelope = line === undefined ? null : (JSON.parse(line) as unknown[][])[0]
    if (typeof envelope?.[2] === 'string') return JSON.parse(envelope[2])
    throw refusal((envelope?.[5] as unknown[] | null | undefined)?.[0])
  }

  /** What `path` leads to in an answer of nested arrays and numbered fields, or `undefined`. */
  const at = (value: unknown, ...path: Array<string | number>): unknown =>
    path.reduce<unknown>((held, key) => (held as Record<string | number, unknown> | null | undefined)?.[key], value)
  const list = (value: unknown) => (Array.isArray(value) ? value as unknown[] : [])
  const words = (value: unknown) => (typeof value === 'string' ? value : '')
  const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
  const cursorOf = (value: unknown) => words(value) || null

  const itemsOf = (value: unknown): PhotoItem[] => list(value).flatMap((raw): PhotoItem[] => {
    const key = words(at(raw, 0))
    const picture = words(at(raw, 1, 0))
    // An item still on its way from another device has no bytes to read yet.
    if (!key || !picture || at(raw, 12, 0) === PARTIAL_UPLOAD) return []
    const extra = list(raw).at(-1)
    return [{
      key,
      takenAt: count(at(raw, 2)),
      zone: Math.round(count(at(raw, 4)) / 60_000),
      width: count(at(raw, 1, 1)),
      height: count(at(raw, 1, 2)),
      picture,
      ...(Array.isArray(at(extra, VIDEO)) ? { durationMs: count(at(extra, VIDEO, 0)) } : {}),
      ...(Array.isArray(at(extra, LIVE)) ? { live: true as const } : {}),
      ...(at(extra, FAVORITE, 0) === true ? { favorite: true as const } : {}),
    }]
  })

  const detailsOf = async (keys: string[]) => {
    const fields = [...Array.from({ length: 24 }, () => null), [], ...Array.from({ length: 10 }, () => null), []]
    const answer = await call('EWgK9e', [[[keys.map(key => [key])], [fields]]])
    return list(at(answer, 0, 1)).flatMap(raw => {
      const key = words(at(raw, 0))
      return key ? [{ key, name: words(at(raw, 1, 3)), size: count(at(raw, 1, 9)) }] : []
    })
  }

  const ops: Record<string, (...args: never[]) => Promise<unknown>> = {
    // The account is never named: its page only has to carry the token of a signed-in session.
    whoami: async () => {
      await tokensOf()
      return 'google-photos'
    },
    timeline: async (cursor: string | null) => {
      const answer = await call('lcxiM', [cursor, null, ITEMS_PER_PAGE, null, 1, LIBRARY])
      return { items: itemsOf(at(answer, 0)), next: cursorOf(at(answer, 1)) }
    },
    albums: async (cursor: string | null) => {
      const answer = await call('Z5xsfc', [cursor, null, null, null, 1, null, null, ALBUMS_PER_PAGE, [2], 5])
      const albums = list(at(answer, 0)).flatMap(raw => {
        const key = words(at(raw, 0))
        const about = at(list(raw).at(-1), ALBUM)
        return key ? [{ key, title: words(at(about, 1)), count: count(at(about, 3)), picture: cursorOf(at(raw, 1, 0)) }] : []
      })
      return { albums, next: cursorOf(at(answer, 1)) }
    },
    album: async (key: string, cursor: string | null) => {
      const answer = await call('snAcKc', [key, cursor, null, null])
      return { items: itemsOf(at(answer, 1)), next: cursorOf(at(answer, 2)) }
    },
    details: detailsOf,
    picture: async (address: string, width: number, height: number) => {
      const url = URL.canParse(address) ? new URL(address) : null
      if (url?.origin !== PICTURES) throw unavailable('Google Photos gave an address it does not keep pictures at.')
      let response: Response
      try {
        response = await fetch(`${PICTURES}${url.pathname.split('=')[0]}=w${width}-h${height}-k-no?authuser=0`, { credentials: 'include' })
      } catch {
        throw unavailable('Google Photos could not be reached.')
      }
      refuseBusy(response)
      if (!response.ok) throw unavailable(`Google Photos answered ${response.status} to a picture.`)
      return new Uint8Array(await response.arrayBuffer())
    },
    locate: async (key: string) => {
      const url = words(at(await call('pLFTfd', [[key], null, null]), 0))
      return url ? { size: Infinity, url } : null
    },
    ping: async () => null,
  }

  // Only this agent's own failures carry their words out; anything else (a body that does not parse) says nothing of what it read.
  const fail = (id: number, error: unknown) => {
    const { code, message } = error as Partial<Failure>
    port.postMessage(typeof code === 'string' && typeof message === 'string'
      ? { id, ok: false, code, message }
      : { id, ok: false, code: 'unavailable', message: 'Google Photos answered something Drive does not read.' })
  }

  port.onmessage = async event => {
    const message = event.data
    if (message.type === 'pull') return fail(message.id, unavailable('Google Photos files are read from their own address.'))
    if (message.type === 'cancel' || message.op === 'open') return
    const op = ops[message.op]
    if (!op) return fail(message.id, unavailable(`No operation ${message.op}.`))
    try {
      const value = await op(...(message.args as never[]))
      port.postMessage({ id: message.id, ok: true, value }, value instanceof Uint8Array ? [value.buffer] : [])
    } catch (error) {
      fail(message.id, error)
    }
  }
}

const DOWNLOADS = 'https://video-downloads.googleusercontent.com'

/** The address `locate` answered, taken only on the host Google Photos keeps files at, since the reader sends cookies there. */
const downloadUrl = (reference: unknown) => {
  const { url } = reference as { url: string }
  if (!URL.canParse(url) || new URL(url).origin !== DOWNLOADS) {
    throw siteError('unavailable', 'Google Photos gave an address it does not keep files at.')
  }
  return url
}

/** The person's Google Photos library, to import from. It is no storage: nothing is ever written there. */
export const GOOGLE_PHOTOS: SiteProvider = {
  id: 'google-photos',
  name: 'Google Photos',
  origin: 'https://photos.google.com',
  appUrl: 'https://photos.google.com/',
  blank: true,
  signInUrl: 'https://accounts.google.com/ServiceLogin?continue=https://photos.google.com/',
  signInWith: 'google',
  domains: [
    'photos.google.com',
    'photos.fife.usercontent.google.com',
    'video-downloads.googleusercontent.com',
    'accounts.google.com',
    'google.com',
    'googleusercontent.com',
  ],
  signedIn: ACCOUNT_PICTURE,
  purpose: 'Import your photos from Google Photos',
  agent: googlePhotosAgent,
  reader: { origin: DOWNLOADS, url: downloadUrl },
}
