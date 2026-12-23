// The OneDrive ODSP v2.0 host and login.live.com as one pure function from a request to an answer, shared by the
// node frames fake and the Playwright routes.
import { createHash, randomBytes } from 'node:crypto'

import type { MockRequest, MockResponse } from './google-service'

export const ONEDRIVE_ORIGIN = 'https://onedrive.live.com'
export const LOGIN_LIVE = 'https://login.live.com'
export const CID = '0123456789abcdef'
export const DRIVE_ID = 'od-drive-0123'
/** Where the web app keeps its token for an account. The person is in the key, so two accounts keep a token each. */
export const tokenKey = (account: string) => `Identity.OAuth.i:0h.f|membership|${account}@example.com|https://api.onedrive.com||`
export const TOKEN_KEY = tokenKey(DRIVE_ID)

type Item = {
  id: string
  name: string
  folder: boolean
  parentId: string | null
  bytes: Uint8Array | null
  modified: number
  contentVersion: number
  metaVersion: number
}

type Upload = {
  segments: string[]
  total: number
  bytes: Uint8Array
  received: number
  token: string
}

type CopyJob = {
  sourceId: string
  parentId: string
  name: string
  pollsLeft: number
  token: string
  done: string | null
  failed: string | null
}

type TokenRecord = { sid: string, expiresAt: number }

export type OnedriveOptions = {
  /** Items a listing answers per page, whatever was asked. */
  pageSize?: number
  /** Token TTL in ms. */
  ttlMs?: number
  /** How many monitor polls answer `inProgress` before `completed`. */
  copyDelayPolls?: number
  now?: () => number
}

export const createOnedriveService = (options: OnedriveOptions = {}) => {
  const { pageSize = 3, ttlMs = 3_600_000, copyDelayPolls = 1, now = Date.now } = options
  const ROOT = 'od-root-0'
  const items = new Map<string, Item>([[ROOT, { id: ROOT, name: 'Documents', folder: true, parentId: null, bytes: null, modified: 0, contentVersion: 1, metaVersion: 1 }]])
  const uploads = new Map<string, Upload>()
  const jobs = new Map<string, CopyJob>()
  const downloads = new Map<string, string>()
  const sessions = new Map<string, string>()
  const tokens = new Map<string, TokenRecord>()
  let serial = 0
  let minted = 0
  let clock = 1_750_000_000_000

  const state = {
    /** The account the next sign-in is to, as its drive's id. Every account sees the same files. */
    account: DRIVE_ID,
    /** Every request: method, host and path. */
    log: [] as string[],
    /** Bytes the download address served. */
    served: 0,
    /** Every ranged GET of the download address. */
    ranges: [] as string[],
    /** The next many API requests answer a rate or availability refusal. */
    rate: 0,
    /** Creating or uploading a file answers storage full. */
    full: false,
    /** Overrides `GET /_api/v2.0/drive` when set. */
    page: null as null | number,
    /** Shifts Content-Range by 1 byte on download. */
    skewRange: false,
    /** When true, copy monitor completion answers 303 redirect instead of JSON 200. */
    copy303: false,
    /** Optional virtual host (e.g. Mirage) for copy monitor Location. */
    copyMonitorHost: '',
    /** The paths of what was moved to the recycle bin, in that order. */
    recycled: [] as string[],
    before: null as null | ((request: MockRequest) => void | Promise<void>),
    after: null as null | ((request: MockRequest, response: MockResponse) => void | Promise<void>),
  }

  const nextId = () => createHash('sha1').update(`od-${serial++}`).digest('hex').slice(0, 18)

  const make = (fields: Pick<Item, 'name' | 'folder' | 'parentId'> & Partial<Item>) => {
    clock += 1_000
    const item: Item = { id: nextId(), bytes: null, modified: clock, contentVersion: 1, metaVersion: 1, ...fields }
    items.set(item.id, item)
    return item
  }

  const childrenOf = (parentId: string) =>
    [...items.values()].filter(item => item.parentId === parentId).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const findChild = (parentId: string, name: string) =>
    childrenOf(parentId).find(item => item.name === name)

  const ensureDirs = (segments: string[]) => {
    let parent = ROOT
    for (const name of segments) {
      const found = findChild(parent, name)
      if (found) {
        if (!found.folder) return null
        parent = found.id
      } else {
        parent = make({ name, folder: true, parentId: parent }).id
      }
    }
    return parent
  }

  const resolveSegments = (segments: string[]) => {
    let current = items.get(ROOT)
    for (const name of segments) {
      if (!current?.folder) return undefined
      current = findChild(current.id, name)
      if (!current) return undefined
    }
    return current
  }

  const pathOf = (item: Item): string => {
    if (!item.parentId || item.parentId === ROOT) return item.name
    const parent = items.get(item.parentId)
    return parent ? `${pathOf(parent)}/${item.name}` : item.name
  }

  const removeTree = (id: string) => {
    for (const child of childrenOf(id)) removeTree(child.id)
    items.delete(id)
  }

  const answer = (status: number, body: Uint8Array | string | null = null, headers: Record<string, string> = {}, cookies: string[] = []): MockResponse =>
    ({ status, headers, cookies, body })

  const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
    answer(status, JSON.stringify(value), { 'content-type': 'application/json; charset=utf-8', ...headers })

  const error = (status: number, code: string, message = code, headers: Record<string, string> = {}) =>
    json(status, { error: { code, message } }, headers)

  const unauthenticated = () =>
    error(401, 'unauthenticated', 'Unauthenticated', { 'www-authenticate': 'Wlid1.1 realm="WindowsLive", fault="BadContextToken"' })

  const html = (body: string, headers: Record<string, string> = {}) =>
    answer(200, `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`, { 'content-type': 'text/html; charset=utf-8', ...headers })

  const signedIn = (request: MockRequest) => {
    const sid = request.cookies.ODSID ?? ''
    return sid !== '' && sessions.has(sid)
  }

  /** The account a request's token is of, while it is good. */
  const bearer = (request: MockRequest): string | undefined => {
    const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')
    const record = tokens.get(match?.[1]?.trim() ?? '')
    return record && record.expiresAt > now() ? sessions.get(record.sid) : undefined
  }

  const mintToken = (sid: string) => {
    const value = `odtok-${randomBytes(12).toString('base64url')}`
    // A later token expires later, also one of the same millisecond.
    const expiration = now() + ttlMs + minted++
    tokens.set(value, { sid, expiresAt: expiration })
    return JSON.stringify({ expiration, value })
  }

  const downloadUrlOf = (item: Item) => {
    const token = randomBytes(9).toString('base64url')
    downloads.set(token, item.id)
    return `${ONEDRIVE_ORIGIN}/personal/${CID}/_layouts/15/download.aspx?UniqueId=${encodeURIComponent(item.id)}&tempauth=${token}`
  }

  const metadata = (item: Item, includeDownload = false) => ({
    id: item.id,
    name: item.name,
    eTag: `"{${item.id}},${item.metaVersion}"`,
    ...(item.folder ? {} : { cTag: `"c:{${item.id}},${item.contentVersion}"` }),
    size: item.folder ? childrenOf(item.id).reduce((sum, child) => sum + (child.bytes?.byteLength ?? 0), 0) : (item.bytes?.byteLength ?? 0),
    lastModifiedDateTime: new Date(item.modified).toISOString(),
    ...(item.folder
      ? { folder: { childCount: childrenOf(item.id).length } }
      : {
          file: { mimeType: 'application/octet-stream' },
          ...(includeDownload ? { '@content.downloadUrl': downloadUrlOf(item) } : {}),
        }),
  })

  const parseJson = (body: Uint8Array | null) => {
    try {
      return JSON.parse(new TextDecoder().decode(body ?? new Uint8Array())) as Record<string, unknown>
    } catch {
      return {}
    }
  }

  const serveRange = (bytes: Uint8Array, range: string | undefined) => {
    const asked = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
    if (!asked) {
      state.served += bytes.byteLength
      return answer(200, bytes, { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength), 'accept-ranges': 'bytes' })
    }
    const start = Number(asked[1])
    const end = Math.min(bytes.byteLength - 1, asked[2] ? Number(asked[2]) : bytes.byteLength - 1)
    if (start >= bytes.byteLength || end < start) return answer(416, null, { 'content-range': `bytes */${bytes.byteLength}` })
    state.ranges.push(`${start}-${end + 1}`)
    state.served += end + 1 - start
    const shift = state.skewRange ? 1 : 0
    return answer(206, bytes.slice(start, end + 1), {
      'content-type': 'application/octet-stream',
      'content-length': String(end + 1 - start),
      'content-range': `bytes ${start + shift}-${end + shift}/${bytes.byteLength}`,
      'accept-ranges': 'bytes',
    })
  }

  const upsertFile = (segments: string[], bytes: Uint8Array): { status: 200 | 201, item: Item } | { status: 400 | 409, item: null } => {
    const name = segments.at(-1) ?? ''
    const parentId = ensureDirs(segments.slice(0, -1))
    if (!parentId) return { status: 400, item: null }
    const existing = findChild(parentId, name)
    if (existing) {
      if (existing.folder) return { status: 409, item: null }
      clock += 1_000
      existing.bytes = bytes
      existing.modified = clock
      existing.contentVersion++
      existing.metaVersion++
      return { status: 200, item: existing }
    }
    return { status: 201, item: make({ name, folder: false, parentId, bytes }) }
  }

  const api = (request: MockRequest, url: URL): MockResponse => {
    const rel = url.pathname.replace(new RegExp(`^(?:/personal/${CID})?/_api/v2\\.0`), '')

    // Pre-authenticated uploadSession and copy monitor endpoints do not carry Authorization.
    const sessionMatch = /^\/drive\/items\/([^/]+)\/uploadSession$/.exec(rel)
    if (sessionMatch?.[1]) {
      const id = decodeURIComponent(sessionMatch[1])
      const upload = uploads.get(id)
      if (!upload || url.searchParams.get('tempauth') !== upload.token) {
        return error(404, 'itemNotFound', 'The upload session was not found')
      }
      if (request.method === 'GET') {
        return json(200, {
          expirationDateTime: new Date(now() + ttlMs).toISOString(),
          nextExpectedRanges: [`${upload.received}-${upload.total - 1}`],
        })
      }
      if (request.method === 'DELETE') {
        uploads.delete(id)
        return answer(204)
      }
      if (request.method === 'PUT') {
        const chunk = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.headers['content-range'] ?? '')
        const body = request.body ?? new Uint8Array()
        if (!chunk || Number(chunk[3]) !== upload.total || Number(chunk[1]) !== upload.received
          || Number(chunk[2]) - Number(chunk[1]) + 1 !== body.byteLength || Number(chunk[2]) >= upload.total) {
          return error(400, 'invalidRequest', 'Invalid Content-Range')
        }
        const isFinal = upload.received + body.byteLength === upload.total
        if (!isFinal && body.byteLength % 327_680 !== 0) {
          return error(400, 'invalidRequest', 'Chunk size must be a multiple of 320 KiB')
        }
        upload.bytes.set(body, upload.received)
        upload.received += body.byteLength
        if (upload.received < upload.total) {
          return json(202, {
            expirationDateTime: new Date(now() + ttlMs).toISOString(),
            nextExpectedRanges: [`${upload.received}-${upload.total - 1}`],
          })
        }
        uploads.delete(id)
        const stored = upsertFile(upload.segments, upload.bytes)
        if (!stored.item) return error(stored.status, 'invalidRequest')
        return json(stored.status, metadata(stored.item, true))
      }
      return answer(405)
    }

    const monitorMatch = new RegExp(`^/drives/${DRIVE_ID}/items/([^/]+)$`).exec(rel)
    if (monitorMatch?.[1] && request.method === 'GET') {
      const job = jobs.get(decodeURIComponent(monitorMatch[1]))
      const cors: Record<string, string> = request.origin ? { 'access-control-allow-origin': '*' } : {}
      if (!job || url.searchParams.get('tempauth') !== job.token) return error(404, 'itemNotFound', 'itemNotFound', cors)
      if (job.pollsLeft > 0) {
        job.pollsLeft--
        return json(200, { status: 'inProgress', percentageComplete: 50 }, cors)
      }
      if (!job.done && !job.failed) {
        const src = items.get(job.sourceId)
        if (!src || src.folder) {
          job.failed = 'itemNotFound'
        } else if (findChild(job.parentId, job.name)) {
          job.failed = 'nameAlreadyExists'
        } else {
          const copied = make({ name: job.name, folder: false, parentId: job.parentId, bytes: src.bytes?.slice() ?? new Uint8Array() })
          job.done = copied.id
        }
      }
      if (job.failed) return json(200, { status: 'failed', error: { code: job.failed, message: job.failed } }, cors)
      if (state.copy303) {
        return answer(303, null, { location: `${ONEDRIVE_ORIGIN}/personal/${CID}/_api/v2.0/drive/items/${job.done}`, ...cors })
      }
      return json(200, { status: 'completed', percentageComplete: 100, resourceId: job.done }, cors)
    }

    if (rel === '/drive' && request.method === 'GET') {
      if (state.page !== null) return answer(state.page, '<!doctype html><title>Error</title>', { 'content-type': 'text/html; charset=utf-8' })
      if (request.headers.authorization) {
        if (!bearer(request)) return unauthenticated()
      } else if (!signedIn(request)) {
        return answer(302, null, { location: `${LOGIN_LIVE}/signin?continue=${encodeURIComponent(ONEDRIVE_ORIGIN + '/')}` })
      }
      return json(200, {
        id: bearer(request) ?? sessions.get(request.cookies.ODSID ?? ''),
        driveType: 'personal',
        webUrl: `${ONEDRIVE_ORIGIN}/personal/${CID}/Documents`,
        owner: { user: { displayName: 'Tester', email: 'tester@example.com' } },
      })
    }

    if (!bearer(request)) return unauthenticated()

    if (state.rate > 0) {
      state.rate--
      return state.rate % 2 === 0
        ? error(429, 'activityLimitReached', 'Too many requests')
        : error(503, 'serviceNotAvailable', 'Service unavailable')
    }

    if (rel === '/drive/root' && request.method === 'GET') {
      const rootItem = items.get(ROOT) as Item
      return json(200, metadata(rootItem))
    }

    if (rel === '/drive/root/children' && request.method === 'GET') {
      const found = childrenOf(ROOT)
      const start = Number(url.searchParams.get('$skiptoken') ?? '0')
      const top = Math.min(pageSize, Number(url.searchParams.get('$top') ?? '1000'))
      const page = found.slice(start, start + top)
      const base = `${ONEDRIVE_ORIGIN}/personal/${CID}/_api/v2.0/drive/items/${ROOT}/children`
      return json(200, {
        value: page.map(item => metadata(item)),
        ...(start + top < found.length ? { '@odata.nextLink': `${base}?$top=${top}&$skiptoken=${start + top}` } : {}),
      })
    }

    const itemRoute = /^\/drive\/items\/([^/]+)(\/children|\/copy|\/permanentDelete)?$/.exec(rel)
    if (itemRoute?.[1]) {
      const id = decodeURIComponent(itemRoute[1])
      const action = itemRoute[2] ?? ''
      const target = items.get(id)
      if (!target) return error(404, 'itemNotFound')
      if (action === '/children' && request.method === 'GET') {
        if (!target.folder) return json(200, { value: [] })
        const found = childrenOf(target.id)
        const start = Number(url.searchParams.get('$skiptoken') ?? '0')
        const top = Math.min(pageSize, Number(url.searchParams.get('$top') ?? '1000'))
        const page = found.slice(start, start + top)
        const base = `${ONEDRIVE_ORIGIN}/personal/${CID}/_api/v2.0/drive/items/${encodeURIComponent(target.id)}/children`
        return json(200, {
          value: page.map(item => metadata(item)),
          ...(start + top < found.length ? { '@odata.nextLink': `${base}?$top=${top}&$skiptoken=${start + top}` } : {}),
        })
      }
      if (action === '/children' && request.method === 'POST') {
        if (!target.folder) return error(400, 'invalidRequest')
        const body = parseJson(request.body)
        const name = typeof body.name === 'string' ? body.name : ''
        if (!name || name.includes('?')) return error(400, 'invalidRequest')
        if (findChild(target.id, name)) return error(409, 'nameAlreadyExists', 'Name already exists')
        return json(201, metadata(make({ name, folder: true, parentId: target.id })))
      }
      if (action === '/copy' && request.method === 'POST') {
        if (target.folder) return error(400, 'invalidRequest')
        const body = parseJson(request.body)
        const name = typeof body.name === 'string' ? body.name : target.name
        const ref = body.parentReference as { id?: unknown, path?: unknown } | undefined
        let parentId: string | undefined
        if (typeof ref?.id === 'string') {
          const folder = items.get(ref.id)
          if (folder?.folder) parentId = folder.id
        } else if (typeof ref?.path === 'string') {
          const match = /^\/drive\/root:\/(.+)$/.exec(ref.path)
          const folder = match?.[1] ? resolveSegments(match[1].split('/').filter(Boolean)) : items.get(ROOT)
          if (folder?.folder) parentId = folder.id
        }
        if (!parentId) return error(400, 'invalidRequest', 'Invalid request')
        if (findChild(parentId, name)) return error(409, 'nameAlreadyExists', 'Name already exists')
        const jobId = nextId()
        const token = randomBytes(9).toString('base64url')
        jobs.set(jobId, { sourceId: target.id, parentId, name, pollsLeft: copyDelayPolls, token, done: null, failed: null })
        const monitorOrigin = state.copyMonitorHost ? `https://${state.copyMonitorHost}` : ONEDRIVE_ORIGIN
        return answer(202, null, { location: `${monitorOrigin}/personal/${CID}/_api/v2.0/drives/${DRIVE_ID}/items/${jobId}?force303=1&tempauth=${token}` })
      }
      if (action === '/permanentDelete' && request.method === 'POST') {
        if (target.id === ROOT) return error(400, 'invalidRequest')
        removeTree(target.id)
        return answer(204)
      }
      if (action === '' && request.method === 'DELETE') {
        if (target.id === ROOT) return error(400, 'invalidRequest')
        state.recycled.push(pathOf(target))
        removeTree(target.id)
        return answer(204)
      }
      if (action === '' && request.method === 'PATCH') {
        if (target.id === ROOT) return error(400, 'invalidRequest')
        const body = parseJson(request.body)
        const name = typeof body.name === 'string' ? body.name : target.name
        const replace = body['@name.conflictBehavior'] === 'replace'
        if (!name || name.includes('?')) return error(400, 'invalidRequest')
        const reference = body.parentReference as { id?: string } | undefined
        const parentId = reference?.id ?? target.parentId ?? ROOT
        if (!items.get(parentId)?.folder) return error(404, 'itemNotFound')
        const existing = findChild(parentId, name)
        if (existing && existing.id !== target.id) {
          if (!replace || existing.folder) return error(409, 'nameAlreadyExists', 'Name already exists')
          removeTree(existing.id)
        }
        clock += 1_000
        target.name = name
        target.parentId = parentId
        target.modified = clock
        target.metaVersion++
        return json(200, metadata(target, true))
      }
      if (action === '' && request.method === 'GET') return json(200, metadata(target, true))
      return error(404, 'itemNotFound')
    }

    const pathMatch = /^\/drive\/root:\/(.+?):(\/children|\/content|\/createUploadSession|\/permanentDelete)?$/.exec(rel)
    if (pathMatch?.[1]) {
      const rawEncoded = pathMatch[1]
      const suffix = pathMatch[2] ?? ''
      const segments = rawEncoded.split('/').map(segment => decodeURIComponent(segment))
      // SharePoint/ODSP answers HTTP 401 invalidRequest when `?` appears in a root:/path: segment.
      if (segments.some(segment => segment.includes('?'))) {
        return error(401, 'invalidRequest', 'A potentially dangerous Request.Path value was detected from the client (?).')
      }
      if (suffix === '' && request.method === 'GET') {
        const item = resolveSegments(segments)
        if (!item) return error(404, 'itemNotFound', 'The resource could not be found.')
        const includeDownload = (url.searchParams.get('$select') ?? '').includes('@content.downloadUrl')
        return json(200, metadata(item, includeDownload))
      }
      if (suffix === '/children' && request.method === 'GET') {
        const item = resolveSegments(segments)
        if (!item) return error(404, 'itemNotFound', 'The resource could not be found.')
        if (!item.folder) return json(200, { value: [] })
        const found = childrenOf(item.id)
        const start = Number(url.searchParams.get('$skiptoken') ?? '0')
        const top = Math.min(pageSize, Number(url.searchParams.get('$top') ?? '1000'))
        const page = found.slice(start, start + top)
        const base = `${ONEDRIVE_ORIGIN}/personal/${CID}/_api/v2.0/drive/items/${encodeURIComponent(item.id)}/children`
        return json(200, {
          value: page.map(child => metadata(child)),
          ...(start + top < found.length ? { '@odata.nextLink': `${base}?$top=${top}&$skiptoken=${start + top}` } : {}),
        })
      }
      if (suffix === '/content' && request.method === 'PUT') {
        if (state.full) return error(507, 'quotaLimitReached', 'OneDrive storage is full')
        const body = request.body ?? new Uint8Array()
        const stored = upsertFile(segments, body)
        if (!stored.item) return error(stored.status, 'invalidRequest')
        return json(stored.status, metadata(stored.item, true))
      }
      if (suffix === '/createUploadSession' && request.method === 'POST') {
        if (state.full) return error(507, 'quotaLimitReached', 'OneDrive storage is full')
        const parentId = ensureDirs(segments.slice(0, -1))
        if (!parentId) return error(400, 'invalidRequest')
        const id = nextId()
        const token = randomBytes(9).toString('base64url')
        // Note: total is checked when each PUT chunk arrives (matching ODSP's Content-Range validation).
        uploads.set(id, { segments, total: -1, bytes: new Uint8Array(0), received: 0, token })
        return json(200, {
          expirationDateTime: new Date(now() + ttlMs).toISOString(),
          nextExpectedRanges: ['0-'],
          uploadUrl: `${ONEDRIVE_ORIGIN}/personal/${CID}/_api/v2.0/drive/items/${id}/uploadSession?tempauth=${token}`,
        })
      }
      if (suffix === '/permanentDelete' && request.method === 'POST') {
        const item = resolveSegments(segments)
        if (!item || item.id === ROOT) return error(404, 'itemNotFound', 'Item not found')
        removeTree(item.id)
        return answer(204)
      }
    }

    return error(404, 'itemNotFound')
  }

  const SIGN_IN_PAGE = `<button id="sign-in" type="button">Sign in</button>
<script>
  document.getElementById('sign-in').addEventListener('click', async () => {
    await fetch('/signin', { method: 'POST', credentials: 'include' })
    location.href = new URLSearchParams(location.search).get('continue') || '${ONEDRIVE_ORIGIN}/'
  })
</script>`

  const newSession = () => {
    const sid = randomBytes(16).toString('base64url')
    sessions.set(sid, state.account)
    return [
      `ODSID=${sid}; Domain=.live.com; Path=/; Secure; SameSite=None; HttpOnly; Max-Age=86400`,
      `ODUSER=1; Domain=.onedrive.live.com; Path=/; Secure; SameSite=None; Max-Age=86400`,
    ]
  }

  const route = (request: MockRequest): MockResponse => {
    const url = new URL(request.url)
    const isMonitorHost = state.copyMonitorHost !== '' && url.origin === `https://${state.copyMonitorHost}`
    if (url.origin === ONEDRIVE_ORIGIN || isMonitorHost) {
      if (url.pathname.startsWith('/_api/v2.0') || url.pathname.startsWith(`/personal/${CID}/_api/v2.0`)) {
        // Initialize upload.total on the first chunk if total was deferred at createUploadSession.
        if (request.method === 'PUT' && url.pathname.endsWith('/uploadSession')) {
          const match = /\/drive\/items\/([^/]+)\/uploadSession$/.exec(url.pathname)
          const upload = match?.[1] ? uploads.get(decodeURIComponent(match[1])) : undefined
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.headers['content-range'] ?? '')
          if (upload && upload.total === -1 && range) {
            const total = Number(range[3])
            if (Number.isInteger(total) && total > 0) {
              upload.total = total
              upload.bytes = new Uint8Array(total)
            }
          }
        }
        return api(request, url)
      }
      if (url.pathname === `/personal/${CID}/_layouts/15/download.aspx` && request.method === 'GET') {
        const id = downloads.get(url.searchParams.get('tempauth') ?? '')
        const item = id ? items.get(id) : undefined
        if (!item?.bytes || item.folder) return error(404, 'itemNotFound')
        return serveRange(item.bytes, request.headers.range)
      }
      if (url.pathname === '/' && request.method === 'GET') {
        if (!signedIn(request)) {
          return answer(302, null, { location: `${LOGIN_LIVE}/signin?continue=${encodeURIComponent(`${ONEDRIVE_ORIGIN}/`)}` })
        }
        const sid = request.cookies.ODSID ?? ''
        const tokenJson = mintToken(sid)
        const key = tokenKey(sessions.get(sid) ?? '')
        return html(
          `<div data-automationid="spartan-od-app-container">OneDrive Mock</div>`
          + `<script>localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(tokenJson)})</script>`,
          { 'x-mock-localstorage': JSON.stringify([[key, tokenJson]]) },
        )
      }
      return error(404, 'itemNotFound')
    }
    if (url.origin === LOGIN_LIVE) {
      if (url.pathname === '/signin' && request.method === 'GET') {
        return signedIn(request)
          ? answer(302, null, { location: url.searchParams.get('continue') ?? `${ONEDRIVE_ORIGIN}/` })
          : html(SIGN_IN_PAGE)
      }
      if (url.pathname === '/signin' && request.method === 'POST') return answer(204, null, {}, newSession())
      return error(404, 'notFound')
    }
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

  return {
    handle,
    state,
    signOut: () => {
      sessions.clear()
      tokens.clear()
    },
    expireTokens: () => {
      tokens.clear()
    },
    files: () => [...items.values()].filter(item => item.id !== ROOT && !item.folder).map(pathOf).sort(),
    folders: () => [...items.values()].filter(item => item.id !== ROOT && item.folder).map(pathOf).sort(),
    bytes: (path: string) => [...items.values()].filter(item => !item.folder && item.id !== ROOT && pathOf(item) === path).map(item => item.bytes ?? new Uint8Array()),
    seed: (path: string, bytes: Uint8Array = new Uint8Array()) => {
      const result = upsertFile(path.split('/').filter(Boolean), bytes)
      return result.item?.id ?? ''
    },
  }
}

export type OnedriveService = ReturnType<typeof createOnedriveService>
