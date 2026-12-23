// The three Google hosts Drive's Google Drive storage talks to, and the sign-in host, as one pure function from a request
// to an answer, shared by the node frames fake and the Playwright routes. It holds the server's side only: cookies come
// in with the request and go out as Set-Cookie lines, and CORS is stated in the answer's headers for the caller to apply.
import { createHash, randomBytes } from 'node:crypto'

export const DRIVE = 'https://drive.google.com'
export const CLIENTS6 = 'https://clients6.google.com'
export const USERCONTENT = 'https://drive.usercontent.google.com'
export const ACCOUNTS = 'https://accounts.google.com'
/** A host of the googleusercontent.com kind `uc` may name a file's address on, which the address alone opens. */
export const FILES = 'https://doc-0s-8k-docs.googleusercontent.com'

const FOLDER = 'application/vnd.google-apps.folder'
const DOCUMENT = 'application/vnd.google-apps.document'
const COOKIES = ['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID'] as const
const SCHEMES: Record<string, string> = { SAPISIDHASH: 'SAPISID', SAPISID1PHASH: '__Secure-1PAPISID', SAPISID3PHASH: '__Secure-3PAPISID' }

export type MockRequest = {
  method: string
  url: string
  /** Lowercase names. */
  headers: Record<string, string>
  body: Uint8Array | null
  /** The origin of the page that made the request, `null` for a navigation. */
  origin: string | null
  /** The cookies the request carries. */
  cookies: Record<string, string>
}

export type MockResponse = { status: number, headers: Record<string, string>, cookies: string[], body: Uint8Array | string | null }

type Item = {
  id: string
  title: string
  mimeType: string
  parents: string[]
  bytes: Uint8Array | null
  created: number
  trashed: boolean
  /** Its download address answers a confirmation page until `uc` is asked for it. */
  gated: boolean
}

type Upload = { title: string, parents: string[], total: number, bytes: Uint8Array, received: number, done: string | null }

type Session = { account: string, cookies: Record<string, string> }

const keyOf = (seed: string) => `AIza${createHash('sha256').update(seed).digest('base64url').slice(0, 35)}`

/** The key Drive's web app sends with its API requests, the only one the API takes. */
export const DRIVE_KEY = keyOf('drive')

const DECOYS = Array.from({ length: 7 }, (_, index) => keyOf(`decoy-${index}`))

const sha1 = (text: string) => createHash('sha1').update(text).digest('hex')

export type GoogleOptions = {
  /** Items a listing answers per page, whatever was asked. */
  pageSize?: number
  /** Where the page keeps the key: `yLTeS` in its config, only beside the metadata host, or nowhere. */
  key?: 'primary' | 'fallback' | 'none'
  /** Whether `about` answers `rootFolderId`; without it the agent goes by the alias `root`. */
  rootFolderId?: boolean
  /** Where the address `uc` answers sits: on the usercontent host itself, or on a googleusercontent.com host. */
  files?: 'usercontent' | 'googleusercontent'
  now?: () => number
}

export const createGoogleService = (options: GoogleOptions = {}) => {
  const { pageSize = 3, key = 'primary', rootFolderId = true, files: filesAt = 'usercontent', now = Date.now } = options
  const ROOT = 'rootFolder0'
  const items = new Map<string, Item>([[ROOT, { id: ROOT, title: 'My Drive', mimeType: FOLDER, parents: [], bytes: null, created: 0, trashed: false, gated: false }]])
  const uploads = new Map<string, Upload>()
  const sessions = new Map<string, Session>()
  const tokens = new Map<string, string>()
  let serial = 0
  let clock = 1_750_000_000_000
  const state = {
    /** The account the next sign-in is to, as its `permissionId`. Every account sees the same files. */
    account: 'perm-0123',
    /** Every request: method, host and path. */
    log: [] as string[],
    /** Bytes the download address served. */
    served: 0,
    /** Every ranged GET of the download address. */
    ranges: [] as string[],
    /** The next many API requests answer a rate refusal. */
    rate: 0,
    /** Creating a file answers storage full. */
    full: false,
    /** What Drive's own page answers in place of itself, such as 503 while Google is busy. */
    page: null as null | number,
    /** A ranged download answers its bytes under a Content-Range naming another range. */
    skewRange: false,
    /** Called with each request before it is answered; may hold it. */
    before: null as null | ((request: MockRequest) => void | Promise<void>),
    /** Called with each request and its answer once the service acted on it; may hold the answer. */
    after: null as null | ((request: MockRequest, response: MockResponse) => void | Promise<void>),
  }

  const nextId = () => createHash('sha1').update(`item-${serial++}`).digest('base64url').slice(0, 20)
  const make = (fields: Pick<Item, 'title' | 'mimeType' | 'parents'> & Partial<Item>) => {
    clock += 1_000
    const item: Item = { id: nextId(), bytes: null, created: clock, trashed: false, gated: false, ...fields }
    items.set(item.id, item)
    return item
  }
  const resolve = (id: string) => (id === 'root' ? ROOT : id)
  const live = (id: string) => {
    const item = items.get(resolve(id))
    return item && !item.trashed ? item : undefined
  }
  const isFolder = (id: string) => live(id)?.mimeType === FOLDER

  const answer = (status: number, body: Uint8Array | string | null = null, headers: Record<string, string> = {}, cookies: string[] = []): MockResponse =>
    ({ status, headers, cookies, body })
  const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
    answer(status, JSON.stringify(value), { 'content-type': 'application/json; charset=UTF-8', ...headers })
  const error = (status: number, reason: string, headers: Record<string, string> = {}) =>
    json(status, { error: { code: status, message: reason, errors: [{ domain: 'global', reason, message: reason }] } }, headers)
  const html = (body: string) => answer(200, `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`, { 'content-type': 'text/html; charset=utf-8' })
  const signInAt = (back = `${DRIVE}/drive/my-drive`) => answer(302, null, { location: `${ACCOUNTS}/ServiceLogin?continue=${encodeURIComponent(back)}` })

  const metadata = (item: Item) => ({
    id: item.id,
    title: item.title,
    mimeType: item.mimeType,
    createdDate: new Date(item.created).toISOString(),
    parents: item.parents.map(id => ({ id })),
    ...(item.bytes && item.mimeType !== DOCUMENT ? { fileSize: String(item.bytes.byteLength) } : {}),
  })

  const sessionOf = (request: MockRequest) => {
    const session = sessions.get(request.cookies.SID ?? '')
    return session && COOKIES.every(name => request.cookies[name] === session.cookies[name]) ? session : undefined
  }
  const signedIn = (request: MockRequest) => sessionOf(request) !== undefined

  // Each cookie the request carries must be matched by its own hash, of a time within five minutes, for this origin.
  const authorized = (request: MockRequest) => {
    const given = new Map<string, string>()
    const parts = (request.headers.authorization ?? '').split(' ')
    for (let at = 0; at + 1 < parts.length; at += 2) given.set(parts[at] ?? '', parts[at + 1] ?? '')
    if (given.size === 0) return false
    for (const [scheme, token] of given) {
      const cookie = SCHEMES[scheme]
      const value = cookie ? request.cookies[cookie] : undefined
      const [time = '', hash] = token.split('_')
      if (!value || Math.abs(now() / 1000 - Number(time)) > 300 || hash !== sha1(`${time} ${value} ${DRIVE}`)) return false
    }
    return COOKIES.every(name => !request.cookies[name] || [...given.keys()].some(scheme => SCHEMES[scheme] === name))
  }

  const cors = (request: MockRequest, allowed: string, expose = ''): Record<string, string> =>
    request.origin === allowed
      ? { 'access-control-allow-origin': allowed, 'access-control-allow-credentials': 'true', ...(expose ? { 'access-control-expose-headers': expose } : {}) }
      : {}

  const preflight = (request: MockRequest, allowed: string, methods: string, headers: string) =>
    request.origin === allowed
      ? answer(200, null, { ...cors(request, allowed), 'access-control-allow-methods': methods, 'access-control-allow-headers': headers })
      : answer(200)

  // A query of `and` and `or` over: '<id>' in parents, title = '<t>', mimeType = or != '<m>', trashed = true or false.
  const parse = (q: string): ((item: Item) => boolean) => {
    const tokens: string[] = []
    const lexer = /\s*(?:'((?:[^'\\]|\\.)*)'|(!=|=|\(|\))|([A-Za-z]+))/y
    while (lexer.lastIndex < q.length) {
      const match = lexer.exec(q)
      if (!match) throw new Error(`the query cannot be read at ${lexer.lastIndex}`)
      tokens.push(match[1] !== undefined ? `'${match[1].replace(/\\(.)/g, '$1')}` : (match[2] ?? match[3] ?? ''))
    }
    let at = 0
    const take = () => tokens[at++] ?? ''
    const literal = () => {
      const token = take()
      if (!token.startsWith('\'')) throw new Error(`a string was expected at ${token}`)
      return token.slice(1)
    }
    const atom = (): ((item: Item) => boolean) => {
      const token = take()
      if (token === '(') {
        const inner = any()
        if (take() !== ')') throw new Error('an unclosed parenthesis')
        return inner
      }
      if (token.startsWith('\'')) {
        const id = resolve(token.slice(1))
        if (take() !== 'in' || take() !== 'parents') throw new Error('only "in parents" takes a string first')
        return item => item.parents.includes(id)
      }
      const operator = take()
      if (token === 'trashed' && operator === '=') {
        const value = take() === 'true'
        return item => item.trashed === value
      }
      if (token === 'title' && operator === '=') {
        // Google compares a title without its case, see where rclone checks what it is answered.
        const value = literal().toLowerCase()
        return item => item.title.toLowerCase() === value
      }
      if (token === 'mimeType' && (operator === '=' || operator === '!=')) {
        const value = literal()
        return item => (item.mimeType === value) === (operator === '=')
      }
      throw new Error(`an unknown term ${token} ${operator}`)
    }
    const all = () => {
      const terms = [atom()]
      while (tokens[at] === 'and') {
        at++
        terms.push(atom())
      }
      return (item: Item) => terms.every(term => term(item))
    }
    const any = (): ((item: Item) => boolean) => {
      const terms = [all()]
      while (tokens[at] === 'or') {
        at++
        terms.push(all())
      }
      return (item: Item) => terms.some(term => term(item))
    }
    const whole = any()
    if (at !== tokens.length) throw new Error('trailing words in the query')
    return whole
  }

  const list = (url: URL, headers: Record<string, string>) => {
    let matches: (item: Item) => boolean
    try {
      matches = parse(url.searchParams.get('q') ?? '')
    } catch {
      return error(400, 'invalidQuery', headers)
    }
    const found = [...items.values()].filter(item => item.id !== ROOT && matches(item)).sort((a, b) => (a.id < b.id ? 1 : -1))
    const start = Number(/^p(\d+)$/.exec(url.searchParams.get('pageToken') ?? 'p0')?.[1] ?? 0)
    const size = Math.min(pageSize, Number(url.searchParams.get('maxResults') ?? 100))
    const page = found.slice(start, start + size)
    return json(200, { items: page.map(metadata), ...(start + size < found.length ? { nextPageToken: `p${start + size}` } : {}) }, headers)
  }

  const fieldsOf = (body: Uint8Array | null) => {
    try {
      return JSON.parse(new TextDecoder().decode(body ?? new Uint8Array())) as { title?: string, mimeType?: string, parents?: Array<{ id: string }> }
    } catch {
      return {}
    }
  }

  const parentsOf = (fields: { parents?: Array<{ id: string }> }) => (fields.parents ?? [{ id: ROOT }]).map(parent => resolve(parent.id))

  const uploadAnswer = (upload: Upload, headers: Record<string, string>) => {
    if (upload.done) return json(200, metadata(items.get(upload.done) as Item), headers)
    return answer(308, null, { ...headers, ...(upload.received > 0 ? { range: `bytes=0-${upload.received - 1}` } : {}) })
  }

  const uploadPut = (request: MockRequest, upload: Upload | undefined, headers: Record<string, string>) => {
    if (!upload) return error(404, 'notFound', headers)
    const range = request.headers['content-range'] ?? ''
    const status = /^bytes \*\/(\d+)$/.exec(range)
    if (status) return Number(status[1]) === upload.total ? uploadAnswer(upload, headers) : error(400, 'badRequest', headers)
    if (upload.done) return error(404, 'notFound', headers)
    const chunk = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)
    const body = request.body ?? new Uint8Array()
    if (!chunk || Number(chunk[3]) !== upload.total || Number(chunk[1]) !== upload.received
      || Number(chunk[2]) - Number(chunk[1]) + 1 !== body.byteLength || Number(chunk[2]) >= upload.total) {
      return error(400, 'badContentRange', headers)
    }
    upload.bytes.set(body, upload.received)
    upload.received += body.byteLength
    if (upload.received === upload.total) upload.done = make({ title: upload.title, mimeType: 'application/octet-stream', parents: upload.parents, bytes: upload.bytes }).id
    return uploadAnswer(upload, headers)
  }

  const clients6 = (request: MockRequest, url: URL): MockResponse => {
    const upload = url.pathname === '/upload/drive/v2internal/files'
    if (request.method === 'OPTIONS') {
      const allowedHeaders = 'authorization, content-type, content-range, x-goog-authuser, x-upload-content-type, x-upload-content-length, x-origin'
      return preflight(request, DRIVE, upload ? 'POST, PUT' : 'GET, POST, PUT, PATCH, DELETE', allowedHeaders)
    }
    const headers = cors(request, DRIVE, 'location, range')
    const uploadId = url.searchParams.get('upload_id')
    if (upload && uploadId) return request.method === 'PUT' ? uploadPut(request, uploads.get(uploadId), headers) : answer(405)
    if (request.headers['x-origin'] !== undefined) return error(400, 'badRequest', headers)
    if (url.searchParams.get('key') !== DRIVE_KEY) return error(400, 'keyInvalid', headers)
    if (request.headers['x-goog-authuser'] !== '0') return error(400, 'authUserRequired', headers)
    if (!signedIn(request) || !authorized(request)) return error(401, 'authError', headers)
    if (state.rate > 0) {
      state.rate--
      return state.rate % 2 === 0 ? error(429, 'rateLimitExceeded', headers) : error(403, 'userRateLimitExceeded', headers)
    }
    if (upload) {
      if (request.method !== 'POST' || url.searchParams.get('uploadType') !== 'resumable') return error(400, 'badRequest', headers)
      const fields = fieldsOf(request.body)
      const total = Number(request.headers['x-upload-content-length'] ?? Number.NaN)
      const parents = parentsOf(fields)
      if (!Number.isInteger(total) || total < 0 || !fields.title) return error(400, 'badRequest', headers)
      if (!parents.every(isFolder)) return error(404, 'notFound', headers)
      if (state.full) return error(403, 'storageQuotaExceeded', headers)
      const id = randomBytes(12).toString('base64url')
      uploads.set(id, { title: fields.title, parents, total, bytes: new Uint8Array(total), received: 0, done: null })
      return answer(200, null, { ...headers, location: `${CLIENTS6}/upload/drive/v2internal/files?uploadType=resumable&upload_id=${id}` })
    }
    const path = url.pathname.replace(/^\/drive\/v2internal/, '')
    if (path === '/about' && request.method === 'GET') {
      return json(200, { user: { permissionId: sessionOf(request)?.account }, ...(rootFolderId ? { rootFolderId: ROOT } : {}) }, headers)
    }
    if (path === '/files' && request.method === 'GET') return list(url, headers)
    if (path === '/files' && request.method === 'POST') {
      const fields = fieldsOf(request.body)
      const parents = parentsOf(fields)
      if (!fields.title || !fields.mimeType) return error(400, 'badRequest', headers)
      if (!parents.every(isFolder)) return error(404, 'notFound', headers)
      const folder = fields.mimeType === FOLDER
      if (!folder && state.full) return error(403, 'storageQuotaExceeded', headers)
      return json(200, metadata(make({ title: fields.title, mimeType: fields.mimeType, parents, bytes: folder ? null : new Uint8Array() })), headers)
    }
    const file = /^\/files\/([^/]+)(\/copy|\/trash)?$/.exec(path)
    const item = file ? live(decodeURIComponent(file[1] ?? '')) : undefined
    if (file && item && item.id !== ROOT) {
      if (file[2] === '/trash') {
        if (request.method !== 'POST') return answer(405)
        item.trashed = true
        return json(200, metadata(item), headers)
      }
      if (file[2] && request.method === 'POST') {
        const fields = fieldsOf(request.body)
        const parents = parentsOf(fields)
        if (!parents.every(isFolder)) return error(404, 'notFound', headers)
        if (state.full) return error(403, 'storageQuotaExceeded', headers)
        return json(200, metadata(make({ title: fields.title ?? item.title, mimeType: item.mimeType, parents, bytes: item.bytes?.slice() ?? null })), headers)
      }
      if (!file[2] && request.method === 'PATCH') {
        const listed = (name: string) => (url.searchParams.get(name) ?? '').split(',').filter(Boolean).map(resolve)
        const [added, removed] = [listed('addParents'), listed('removeParents')]
        const parents = [...item.parents.filter(id => !removed.includes(id)), ...added]
        // Google keeps an item in one folder, takes no parents in the body, and none that the item was not in away. What it
        // does with a folder that is both added and taken away is not known.
        const isRefused = parents.length !== 1 || removed.some(id => !item.parents.includes(id) || added.includes(id))
        if (fieldsOf(request.body).parents || isRefused) return error(403, 'cannotAddParent', headers)
        if (!parents.every(isFolder)) return error(404, 'notFound', headers)
        Object.assign(item, { title: fieldsOf(request.body).title ?? item.title, parents })
        return json(200, metadata(item), headers)
      }
      if (!file[2] && request.method === 'DELETE') {
        items.delete(item.id)
        return answer(204, null, headers)
      }
      if (!file[2] && request.method === 'GET') {
        return url.searchParams.get('alt') === 'media' ? error(400, 'badRequest', headers) : json(200, metadata(item), headers)
      }
    }
    return error(404, 'notFound', headers)
  }

  const serve = (bytes: Uint8Array, range: string | undefined, headers: Record<string, string> = {}) => {
    const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
    if (!asked) {
      state.served += bytes.byteLength
      return answer(200, bytes, { ...headers, 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) })
    }
    const start = Number(asked[1])
    const end = Math.min(bytes.byteLength - 1, asked[2] ? Number(asked[2]) : bytes.byteLength - 1)
    if (start >= bytes.byteLength || end < start) return answer(416, null, { ...headers, 'content-range': `bytes */${bytes.byteLength}` })
    state.ranges.push(`${start}-${end + 1}`)
    state.served += end + 1 - start
    const shift = state.skewRange ? 1 : 0
    return answer(206, bytes.slice(start, end + 1), {
      ...headers,
      'content-type': 'application/octet-stream',
      'content-length': String(end + 1 - start),
      'content-range': `bytes ${start + shift}-${end + shift}/${bytes.byteLength}`,
    })
  }

  const download = (request: MockRequest, url: URL): MockResponse => {
    if (!signedIn(request)) return signInAt()
    const item = live(url.searchParams.get('id') ?? '')
    if (!item?.bytes || item.mimeType === FOLDER) return error(404, 'notFound')
    if (item.gated) return html('<p>Google Drive can\'t scan this file for viruses.</p><form><input type="submit" value="Download anyway"></form>')
    return serve(item.bytes, request.headers.range)
  }

  // Opened by the token in its address alone; readable from the usercontent origin, with nothing exposed beyond the safe headers.
  const fileHost = (request: MockRequest, url: URL): MockResponse => {
    const headers = cors(request, USERCONTENT)
    if (request.method === 'OPTIONS') return preflight(request, USERCONTENT, 'GET', 'range')
    const item = live(tokens.get(url.searchParams.get('at') ?? '') ?? '')
    if (request.method !== 'GET' || !item?.bytes) return error(404, 'notFound', headers)
    return serve(item.bytes, request.headers.range, headers)
  }

  const usercontent = (request: MockRequest, url: URL): MockResponse => {
    if (url.pathname === '/uc') {
      if (request.method === 'OPTIONS') return preflight(request, DRIVE, 'POST', 'x-drive-first-party, x-json-requested')
      const headers = cors(request, DRIVE)
      if (request.method !== 'POST' || request.origin !== DRIVE || request.headers['x-drive-first-party'] !== 'DriveWebUi') return error(403, 'forbidden', headers)
      if (!signedIn(request)) return error(401, 'authError', headers)
      const item = live(url.searchParams.get('id') ?? '')
      if (!item?.bytes) return error(404, 'notFound', headers)
      item.gated = false
      const token = randomBytes(9).toString('base64url')
      tokens.set(token, item.id)
      const downloadUrl = filesAt === 'googleusercontent'
        ? `${FILES}/docs/securesc/x/${encodeURIComponent(item.id)}?e=download&at=${token}`
        : `${USERCONTENT}/download?id=${encodeURIComponent(item.id)}&export=download&authuser=0&confirm=t&uuid=${randomBytes(6).toString('hex')}&at=${token}`
      return answer(200, `)]}'\n${JSON.stringify({ downloadUrl, fileName: item.title, sizeBytes: item.bytes.byteLength, scanResult: 'SCAN_CLEAN' })}`, {
        ...headers,
        'content-type': 'application/json; charset=utf-8',
      })
    }
    if (url.pathname === '/download' && request.method === 'GET') return download(request, url)
    return error(404, 'notFound')
  }

  const page = () => {
    const config = key === 'primary' ? `"yLTeS":"${DRIVE_KEY}",` : ''
    const metadataHost = key === 'none' ? `"${DECOYS[6]}","https://drivemetadata.clients6.google.com/x"` : `"${DRIVE_KEY}","https://drivemetadata.clients6.google.com"`
    const before = DECOYS.slice(0, 3).map((each, index) => `"k${index}":"${each}"`).join(',')
    const after = DECOYS.slice(3, 6).map((each, index) => `"m${index}":"${each}"`).join(',')
    return html(`<script>window.WIZ_global_data={${before},${config}${after},"md":[${metadataHost}]}</script>`
      + '<div id="gb"><a role="button" aria-expanded="false" href="https://accounts.google.com/SignOutOptions?hl=en"><img class="gbii" alt=""></a></div>'
      + '<button guidedhelpid="new_menu_button">New</button>')
  }

  const drive = (request: MockRequest, url: URL): MockResponse => {
    if (url.pathname === '/drive/my-drive' && request.method === 'GET') {
      if (state.page !== null) return answer(state.page, '<!doctype html><title>Error</title>', { 'content-type': 'text/html; charset=utf-8' })
      return signedIn(request) ? page() : signInAt()
    }
    if (url.pathname === '/') return answer(302, null, { location: `${DRIVE}/drive/my-drive` })
    return error(404, 'notFound')
  }

  const SIGN_IN_PAGE = `<button id="sign-in" type="button">Sign in</button>
<script>
  document.getElementById('sign-in').addEventListener('click', async () => {
    await fetch('/signin', { method: 'POST', credentials: 'include' })
    location.href = new URLSearchParams(location.search).get('continue') || '${DRIVE}/drive/my-drive'
  })
</script>`

  /** A session's Set-Cookie lines, the way the sign-in host sets them: for every google.com host, and one for itself. */
  const linesOf = (sid: string, session: Session, maxAge = 86_400) => {
    const line = (name: string, value: string, more = '') => `${name}=${value}; Path=/; Secure; SameSite=None; Max-Age=${maxAge}${more}`
    return [
      line('SID', sid, '; Domain=.google.com; HttpOnly'),
      ...COOKIES.map(name => line(name, session.cookies[name] ?? '', '; Domain=.google.com')),
      line('LSID', sid, '; HttpOnly'),
    ]
  }

  const newSession = () => {
    const session = { account: state.account, cookies: Object.fromEntries(COOKIES.map(name => [name, randomBytes(12).toString('base64url')])) }
    const sid = randomBytes(16).toString('base64url')
    sessions.set(sid, session)
    return linesOf(sid, session)
  }

  const accounts = (request: MockRequest, url: URL): MockResponse => {
    if (url.pathname === '/ServiceLogin' && request.method === 'GET') {
      const back = { location: url.searchParams.get('continue') ?? `${DRIVE}/drive/my-drive` }
      if (signedIn(request)) return answer(302, null, back)
      // Its own cookie is enough for the sign-in host to sign the others in again, with nothing shown.
      const { LSID = '' } = request.cookies
      const session = sessions.get(LSID)
      return session ? answer(302, null, back, linesOf(LSID, session)) : html(SIGN_IN_PAGE)
    }
    if (url.pathname === '/Logout' && request.method === 'GET') return { ...html('Signed out'), cookies: linesOf('', { account: '', cookies: {} }, 0) }
    if (url.pathname === '/signin' && request.method === 'POST') return answer(204, null, {}, newSession())
    return error(404, 'notFound')
  }

  const route = (request: MockRequest): MockResponse => {
    const url = new URL(request.url)
    if (url.origin === CLIENTS6) return clients6(request, url)
    if (url.origin === USERCONTENT) return usercontent(request, url)
    if (url.origin === DRIVE) return drive(request, url)
    if (url.origin === ACCOUNTS) return accounts(request, url)
    if (url.origin === FILES) return fileHost(request, url)
    return error(404, 'notFound')
  }

  const handle = async (request: MockRequest): Promise<MockResponse> => {
    const url = new URL(request.url)
    state.log.push(`${request.method} ${url.host}${url.pathname}`)
    await state.before?.(request)
    const response = route(request)
    await state.after?.(request, response)
    return response
  }

  const folderOf = (path: string) => {
    let parent = ROOT
    for (const title of path.split('/').filter(Boolean)) {
      const found = [...items.values()].filter(item => !item.trashed && item.mimeType === FOLDER && item.parents.includes(parent) && item.title === title)
        .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))[0]
      parent = found?.id ?? make({ title, mimeType: FOLDER, parents: [parent] }).id
    }
    return parent
  }

  const pathOf = (item: Item): string => {
    const parent = items.get(item.parents[0] ?? '')
    return parent && parent.id !== ROOT ? `${pathOf(parent)}/${item.title}` : item.title
  }

  const files = (trashed = false) => [...items.values()].filter(item => item.trashed === trashed && item.mimeType !== FOLDER && item.id !== ROOT)

  return {
    handle,
    state,
    /** Revokes every session on the service's side; the cookies stay where they were. */
    signOut: () => sessions.clear(),
    newSession,
    /** Whether a request carries a session this account knows. */
    signedIn,
    /** Every file not in the trash by its path from the root, sorted, a path once per file of that title. */
    files: () => files().map(pathOf).sort(),
    /** The files in the trash by the path they were at, sorted. */
    trash: () => files(true).map(pathOf).sort(),
    /** Every folder not in the trash by its path from the root, sorted. */
    folders: () => [...items.values()].filter(item => item.id !== ROOT && !item.trashed && item.mimeType === FOLDER).map(pathOf).sort(),
    bytes: (path: string) => files().filter(item => pathOf(item) === path).map(item => item.bytes ?? new Uint8Array()),
    /** The ids of the folders at `path`, oldest first. */
    folderIds: (path: string) => [...items.values()].filter(item => !item.trashed && item.mimeType === FOLDER && item.id !== ROOT && pathOf(item) === path)
      .sort((a, b) => a.created - b.created).map(item => item.id),
    /** The folder each file at `path` is in. */
    parentIds: (path: string) => files().filter(item => pathOf(item) === path).map(item => item.parents[0] ?? ''),
    uploads: () => uploads.size,
    /** Puts an item at `path` as the person or Drive's own web app would, without the API. */
    seed: (path: string, fields: { bytes?: Uint8Array, mimeType?: string, trashed?: boolean, gated?: boolean, folder?: boolean, created?: number, parent?: string } = {}) => {
      const segments = path.split('/')
      const title = segments.pop() ?? ''
      const parent = fields.parent ?? folderOf(segments.join('/'))
      const mimeType = fields.folder ? FOLDER : fields.mimeType ?? 'application/octet-stream'
      const item = make({ title, mimeType, parents: [parent], bytes: fields.folder ? null : fields.bytes ?? new Uint8Array(), trashed: fields.trashed ?? false, gated: fields.gated ?? false })
      if (fields.created !== undefined) item.created = fields.created
      return item.id
    },
    /** Makes the download address of every file at `path` answer a confirmation page until `uc` is asked for it. */
    gate: (path: string) => {
      for (const item of files().filter(each => pathOf(each) === path)) item.gated = true
    },
  }
}

export type GoogleService = ReturnType<typeof createGoogleService>
