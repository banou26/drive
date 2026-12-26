import type { SiteAgent, SiteProvider } from './agent'

/**
 * The agent in an empty page at onedrive.live.com. Personal OneDrive runs on SharePoint/ODSP on the same origin, so
 * reads (`open`) fetch directly from `@content.downloadUrl` with no separate reader page. Cookie-only requests identify
 * the signed-in account and personal site base; writes, listings and session reads send the OAuth Bearer token cached
 * in `localStorage`, silently refreshing it through a hidden child frame on `onedrive.live.com` when it is missing,
 * expired or another account's.
 */
export const onedriveAgent: SiteAgent = (port, options) => {
  type Item = {
    id: string
    name?: string
    size?: number
    eTag?: unknown
    cTag?: unknown
    folder?: unknown
    file?: unknown
    lastModifiedDateTime?: string
    '@content.downloadUrl'?: unknown
  }
  type Failure = { code: string, message: string }
  type Handle = { path: string, total: number, url: string | null, prevTag: string | null }

  const ORIGIN = 'https://onedrive.live.com'
  const ROOT_API = 'https://onedrive.live.com/_api/v2.0'
  const MIB = 1_048_576
  const TOKEN_PREFIX = 'Identity.OAuth.'
  const TOKEN_SUFFIX = '|https://api.onedrive.com||'
  const TOKEN_MARGIN_MS = 60_000
  const REFRESH_TIMEOUT_MS = 25_000
  const REFRESH_POLL_MS = 200
  const CROSS_ORIGIN_GRACE_MS = 4_000
  const COPY_POLL_MS = 250
  const COPY_TIMEOUT_MS = 40_000

  const failure = (code: string, message: string): Failure => ({ code, message })
  const signedOut = () => failure('signed-out', 'OneDrive is signed out.')
  const unavailable = (message: string) => failure('unavailable', message)
  const rawFetch = (url: string, init?: RequestInit) => fetch(url, init)

  let apiBase: Promise<string> | null = null
  let owner = options.account
  let used: string | null = null
  let refreshing: Promise<string> | null = null
  const finished = new Set<string>()
  const reads = new Map<number, { opening: Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>, left: number } | null>, rest: Uint8Array | null }>()

  const isApiUrl = (raw: unknown): raw is string =>
    typeof raw === 'string' && URL.canParse(raw) && new URL(raw).origin === ORIGIN

  const isContentUrl = (raw: unknown): raw is string => {
    if (typeof raw !== 'string' || !URL.canParse(raw)) return false
    const parsed = new URL(raw)
    const host = parsed.hostname
    return parsed.protocol === 'https:'
      && (parsed.origin === ORIGIN
        || host === 'api.onedrive.com'
        || host === 'my.microsoftpersonalcontent.com'
        || host.endsWith('.microsoftpersonalcontent.com'))
  }

  const monitorUrlOf = (raw: unknown): string | null => {
    if (typeof raw !== 'string' || raw.length === 0) return null
    if (raw.startsWith('/')) return new URL(raw, ORIGIN).href
    if (isContentUrl(raw)) return raw
    if (!URL.canParse(raw)) return null
    const parsed = new URL(raw)
    return parsed.protocol === 'https:'
      && (parsed.hostname === 's-onedrive-live-com.sdbx.app' || parsed.hostname === 's-my-microsoftpersonalcontent-com.sdbx.app')
      ? raw
      : null
  }

  const deriveBase = (webUrl: unknown): string => {
    if (typeof webUrl === 'string' && URL.canParse(webUrl)) {
      const parsed = new URL(webUrl)
      const match = /^(\/personal\/[^/]+)/.exec(parsed.pathname)
      if (parsed.origin === ORIGIN && match?.[1]) return `${ORIGIN}${match[1]}/_api/v2.0`
    }
    return ROOT_API
  }

  const readToken = (): string | null => {
    try {
      const deadline = Date.now() + TOKEN_MARGIN_MS
      let bestValue: string | null = null
      let bestExpiry = 0
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (!key || !key.startsWith(TOKEN_PREFIX) || !key.endsWith(TOKEN_SUFFIX)) continue
        const raw = localStorage.getItem(key)
        if (!raw) continue
        try {
          const parsed = JSON.parse(raw) as { expiration?: unknown, value?: unknown }
          if (
            typeof parsed.value === 'string'
            && parsed.value.length > 0
            && typeof parsed.expiration === 'number'
            && parsed.expiration > deadline
            && parsed.expiration > bestExpiry
          ) {
            bestValue = parsed.value
            bestExpiry = parsed.expiration
          }
        } catch {}
      }
      return bestValue
    } catch {
      throw unavailable('OneDrive storage is blocked in this frame.')
    }
  }

  const clearTokens = () => {
    try {
      const keys: string[] = []
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (key && key.startsWith(TOKEN_PREFIX) && key.endsWith(TOKEN_SUFFIX)) keys.push(key)
      }
      for (const key of keys) localStorage.removeItem(key)
    } catch {}
  }

  const probe = async (): Promise<{ id: string, base: string }> => {
    let response: Response
    try {
      response = await rawFetch(`${ROOT_API}/drive`, { credentials: 'include', redirect: 'manual' })
    } catch {
      throw unavailable('OneDrive could not be reached.')
    }
    if (response.type === 'opaqueredirect' || response.status === 401 || response.status === 403) throw signedOut()
    if (response.status === 429 || response.status >= 500) throw unavailable(`OneDrive is busy (${response.status}).`)
    if (!response.ok) throw signedOut()
    let data: { id?: unknown, webUrl?: unknown }
    try {
      data = await response.json() as { id?: unknown, webUrl?: unknown }
    } catch {
      throw unavailable('OneDrive answered something Drive does not read.')
    }
    if (typeof data.id !== 'string' || data.id.length === 0) throw unavailable('OneDrive answered something Drive does not read.')
    owner ??= data.id
    if (data.id !== owner) throw signedOut()
    const base = deriveBase(data.webUrl)
    apiBase = Promise.resolve(base)
    return { id: data.id, base }
  }

  const baseOf = () => {
    if (apiBase) return apiBase
    const loading = probe().then(answer => answer.base)
    apiBase = loading
    loading.catch(() => {
      if (apiBase === loading) apiBase = null
    })
    return loading
  }

  const refreshToken = (force: boolean, rejected?: string): Promise<string> => {
    if (refreshing) return refreshing
    const running = (async () => {
      await probe()
      const current = readToken()
      if (current && (!force || (rejected !== undefined && current !== rejected))) return current
      if (force) clearTokens()
      const host = document.body ?? document.documentElement
      if (!host) throw unavailable('OneDrive could not refresh the session.')
      const frame = document.createElement('iframe')
      frame.setAttribute('style', 'position:fixed;left:-10px;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none')
      frame.src = `${ORIGIN}/`
      host.appendChild(frame)
      try {
        const deadline = Date.now() + REFRESH_TIMEOUT_MS
        let crossSince = 0
        while (Date.now() < deadline) {
          const win = frame.contentWindow
          if (win) {
            let href = ''
            let cross = false
            try {
              href = win.location.href
            } catch {
              cross = true
            }
            if (cross || (href && href !== 'about:blank' && URL.canParse(href) && new URL(href).origin !== ORIGIN)) {
              if (crossSince === 0) crossSince = Date.now()
              if (Date.now() - crossSince >= CROSS_ORIGIN_GRACE_MS) {
                // A frame that could not load looks the same, and then OneDrive cannot be reached for this either.
                await probe()
                apiBase = null
                throw signedOut()
              }
            } else {
              crossSince = 0
            }
          }
          const token = readToken()
          if (token) return token
          await new Promise(resolve => setTimeout(resolve, REFRESH_POLL_MS))
        }
        throw unavailable('OneDrive did not provide a session token.')
      } finally {
        frame.remove()
      }
    })()
    refreshing = running
    running.finally(() => {
      if (refreshing === running) refreshing = null
    }).catch(() => {})
    return running
  }

  const tokenOf = (force = false, rejected?: string): Promise<string> => {
    const cached = readToken()
    if (cached && (!force || (rejected !== undefined && cached !== rejected))) return Promise.resolve(cached)
    return refreshToken(force, rejected)
  }

  const errorCodeOf = async (response: Response): Promise<string | undefined> => {
    try {
      const parsed = await response.clone().json() as { code?: unknown, error?: { code?: unknown } }
      const code = parsed?.error?.code ?? parsed?.code
      return typeof code === 'string' ? code : undefined
    } catch {
      return undefined
    }
  }

  // The web app keeps a token per person and signing out leaves it there, so one not used here before may be another
  // account's. The service is asked with it, at this drive's own address, where every other request goes.
  const isMine = async (token: string) => {
    const response = await sessionFetch(`${await baseOf()}/drive?$select=id`, { headers: { authorization: `Bearer ${token}` } })
    if (response.status === 429 || response.status >= 500) throw await refusal(response, 'the account')
    return response.ok && (await response.json() as Item).id === owner
  }

  // SharePoint answers 401 with `code: "invalidRequest"` on disallowed path characters (such as `?`); only
  // `unauthenticated` / `InvalidAuthenticationToken` (or an unparsed 401) indicates a stale or missing token.
  const send = async (url: string, init: RequestInit = {}, again = true): Promise<Response> => {
    let token = await tokenOf(false)
    if (used !== token && !await isMine(token)) token = await tokenOf(true, token)
    used = token
    let response: Response
    try {
      response = await rawFetch(url, {
        ...init,
        credentials: 'omit',
        headers: { ...init.headers as Record<string, string> | undefined, authorization: `Bearer ${token}` },
      })
    } catch {
      throw unavailable('OneDrive could not be reached.')
    }
    if (response.status !== 401) return response
    const code = await errorCodeOf(response)
    if (code !== undefined && code !== 'unauthenticated' && code !== 'InvalidAuthenticationToken') return response
    if (!again) throw signedOut()
    await tokenOf(true, token)
    return send(url, init, false)
  }

  const refusal = async (response: Response, what: string): Promise<Failure> => {
    const code = await errorCodeOf(response)
    const { status } = response
    if (status === 404 || status === 410 || code === 'itemNotFound') return failure('not-found', `OneDrive does not know ${what}.`)
    if (status === 409 || code === 'nameAlreadyExists') return failure('exists', `OneDrive already has ${what}.`)
    if (status === 507 || code === 'quotaLimitReached') return unavailable('OneDrive storage is full.')
    if (status === 429 || status >= 500 || code === 'activityLimitReached' || code === 'serviceNotAvailable') {
      return unavailable(`OneDrive is busy (${status}).`)
    }
    if (status === 403) return failure('denied', `OneDrive refused ${what}.`)
    if (code === 'invalidRequest') return unavailable(`OneDrive rejected ${what}.`)
    return unavailable(`OneDrive answered ${status} to ${what}.`)
  }

  const accepted = async (response: Response, what: string) => {
    if (!response.ok) throw await refusal(response, what)
    return response
  }

  const split = (path: string) => (path === '' ? [] : path.split('/').filter(Boolean))
  const base = split(options.folder)
  const segmentsOf = (path: string) => (path.startsWith('/') ? split(path.slice(1)) : [...base, ...split(path)])
  const WALK_CONCURRENCY = 4
  const WALK_MAX_FILES = 5_000

  const itemUrl = (api: string, segments: string[], suffix = '') =>
    (segments.length === 0 ? `${api}/drive/root${suffix}` : `${api}/drive/root:/${segments.map(encodeURIComponent).join('/')}:${suffix}`)

  const ensureFolder = async (api: string, segments: string[]): Promise<string> => {
    const existing = await send(itemUrl(api, segments, '?$select=id,folder'))
    if (existing.ok) {
      const item = await existing.json() as Item
      if (!item.folder) throw unavailable('OneDrive cannot put a folder where a file sits.')
      return item.id
    }
    if (existing.status !== 404) throw await refusal(existing, 'a folder')
    if (segments.length === 0) throw await refusal(existing, 'the drive root')
    const parentSegments = segments.slice(0, -1)
    const parentId = await ensureFolder(api, parentSegments)
    const name = segments[segments.length - 1] ?? ''
    const created = await send(`${api}/drive/items/${encodeURIComponent(parentId)}/children`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, folder: {}, '@name.conflictBehavior': 'fail' }),
    })
    if (created.status === 409) {
      const reread = await accepted(await send(itemUrl(api, segments, '?$select=id,folder')), 'a folder')
      const item = await reread.json() as Item
      if (!item.folder) throw unavailable('OneDrive cannot put a folder where a file sits.')
      return item.id
    }
    return ((await accepted(created, 'a new folder')).json() as Promise<Item>).then(item => item.id)
  }

  const walk = async (api: string, startUrl: string, startPrefix: string): Promise<{ path: string, size: number, modified: number }[]> => {
    const files: Array<{ path: string, size: number, modified: number }> = []
    const queue: Array<{ url: string, prefix: string }> = [{ url: startUrl, prefix: startPrefix }]
    let at = 0
    const worker = async () => {
      while (at < queue.length && files.length < WALK_MAX_FILES) {
        const task = queue[at++]
        if (!task) break
        const items: Item[] = []
        let next: string | null = task.url
        let missing = false
        while (next) {
          const response = await send(next)
          if (response.status === 404) {
            missing = true
            break
          }
          const page = await (await accepted(response, 'a listing')).json() as { value?: Item[], '@odata.nextLink'?: unknown }
          items.push(...(page.value ?? []))
          const link = page['@odata.nextLink']
          if (link === undefined || link === null) {
            next = null
          } else {
            if (!isApiUrl(link)) throw unavailable('OneDrive gave an address it does not list files from.')
            next = link
          }
        }
        if (missing) continue
        for (const item of items) {
          if (!item.name) continue
          const path = task.prefix ? `${task.prefix}/${item.name}` : item.name
          if (item.folder) {
            queue.push({
              url: `${api}/drive/items/${encodeURIComponent(item.id)}/children?$top=1000&$select=id,name,size,folder,file,lastModifiedDateTime`,
              prefix: path,
            })
          } else if (item.file && typeof item.size === 'number') {
            if (files.length < WALK_MAX_FILES) {
              files.push({ path, size: item.size, modified: Date.parse(item.lastModifiedDateTime ?? '') || 0 })
            }
          }
        }
      }
    }
    while (at < queue.length && files.length < WALK_MAX_FILES) {
      await Promise.all(Array.from({ length: Math.min(WALK_CONCURRENCY, queue.length - at) }, worker))
    }
    return files
  }

  const handleOf = (upload: string) => JSON.parse(upload) as Handle

  const nextRangeOf = (ranges: unknown): number | null => {
    if (!Array.isArray(ranges) || ranges.length === 0) return null
    const match = /^(\d+)-/.exec(String(ranges[0]))
    return match?.[1] ? Number(match[1]) : null
  }

  const sessionFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    try {
      return await rawFetch(url, { ...init, credentials: 'omit' })
    } catch {
      throw unavailable('OneDrive could not be reached.')
    }
  }

  const metaOf = async (api: string, path: string): Promise<Item | null> => {
    const response = await send(itemUrl(api, segmentsOf(path), '?$select=id,size,eTag,cTag,file,folder'))
    if (response.status === 404) return null
    return await (await accepted(response, path)).json() as Item
  }

  const tagOf = (item: Item | null): string | null => {
    if (!item || !item.file) return null
    if (typeof item.cTag === 'string' && item.cTag.length > 0) return item.cTag
    return typeof item.eTag === 'string' && item.eTag.length > 0 ? item.eTag : null
  }

  const landed = async (handle: Handle): Promise<boolean> => {
    const item = await metaOf(await baseOf(), handle.path)
    const tag = tagOf(item)
    return Boolean(item && item.file && item.size === handle.total
      && (handle.prevTag === null || (tag !== null && tag !== handle.prevTag)))
  }

  const runCopy = async (api: string, srcId: string, parentId: string, name: string, to: string) => {
    const copied = await send(`${api}/drive/items/${encodeURIComponent(srcId)}/copy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, parentReference: { id: parentId } }),
    })
    if (copied.status === 200 || copied.status === 201) {
      await copied.json().catch(() => null)
      return
    }
    if (copied.status !== 202) throw await refusal(copied, 'a copy')
    const monitor = monitorUrlOf(copied.headers.get('location'))
    if (!monitor) throw unavailable('OneDrive started no copy monitor.')
    const deadline = Date.now() + COPY_TIMEOUT_MS
    while (Date.now() < deadline) {
      const polled = await sessionFetch(monitor, { redirect: 'manual' })
      if (polled.type === 'opaqueredirect' || polled.status === 303) return
      const state = await (await accepted(polled, 'a copy')).json() as {
        status?: unknown
        resourceId?: unknown
        id?: unknown
        error?: { code?: unknown, message?: unknown }
      }
      if (state.status === 'completed' || (state.status === undefined && (typeof state.resourceId === 'string' || typeof state.id === 'string'))) {
        return
      }
      if (state.status === 'failed') {
        if (state.error?.code === 'nameAlreadyExists') throw failure('exists', `${to} exists.`)
        throw unavailable(typeof state.error?.message === 'string' ? state.error.message : 'OneDrive could not copy this file.')
      }
      await new Promise(resolve => setTimeout(resolve, COPY_POLL_MS))
    }
    throw unavailable('OneDrive took too long to copy.')
  }

  const moveTo = async (api: string, id: string, from: string, to: string) => {
    const segments = segmentsOf(to)
    const name = segments.pop() ?? ''
    const isRenamed = segments.join('/') === segmentsOf(from).slice(0, -1).join('/')
    await accepted(await send(`${api}/drive/items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, ...(isRenamed ? {} : { parentReference: { id: await ensureFolder(api, segments) } }), '@name.conflictBehavior': 'fail' }),
    }), to)
    return null
  }

  const ops: Record<string, (...args: never[]) => Promise<unknown>> = {
    whoami: async () => (await probe()).id,
    size: async (path: string) => {
      const item = await metaOf(await baseOf(), path)
      return item && item.file && typeof item.size === 'number' ? item.size : null
    },
    remove: async (path: string) => {
      const api = await baseOf()
      const item = await metaOf(api, path)
      if (!item || !item.file) return null
      const response = await send(`${api}/drive/items/${encodeURIComponent(item.id)}/permanentDelete`, { method: 'POST' })
      if (response.status !== 404) await accepted(response, 'a removal')
      return null
    },
    removeFile: async (path: string, size: number, forGood: boolean) => {
      const api = await baseOf()
      const item = await metaOf(api, path)
      if (!item?.file || item.size !== size) return null
      const url = `${api}/drive/items/${encodeURIComponent(item.id)}`
      await accepted(await (forGood ? send(`${url}/permanentDelete`, { method: 'POST' }) : send(url, { method: 'DELETE' })), 'a removal')
      return null
    },
    copy: async (from: string, to: string, createOnly: boolean) => {
      const api = await baseOf()
      const src = await metaOf(api, from)
      if (!src || !src.file) throw failure('not-found', `${from} is not in OneDrive.`)

      const dst = await metaOf(api, to)
      if (dst && !dst.file) throw unavailable('OneDrive cannot put a file where a folder sits.')
      if (dst && createOnly) throw failure('exists', `${to} exists.`)
      if (dst && dst.id === src.id) return null

      const dstSegments = segmentsOf(to)
      const destName = dstSegments.at(-1) ?? ''
      const parentId = await ensureFolder(api, dstSegments.slice(0, -1))
      if (!dst) {
        await runCopy(api, src.id, parentId, destName, to)
        return null
      }

      // Overwrites copy into a sibling temp file first, then atomically replace `to` so failures leave `dst` intact.
      const tempName = `.drive-copy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      await runCopy(api, src.id, parentId, tempName, to)
      const tempPath = [...split(to).slice(0, -1), tempName].join('/')
      let temp: Item | null = null
      for (let attempt = 0; attempt < 5; attempt++) {
        temp = await metaOf(api, tempPath)
        if (temp) break
        if (attempt < 4) await new Promise(resolve => setTimeout(resolve, COPY_POLL_MS))
      }
      if (!temp || !temp.file) throw unavailable('OneDrive could not finish copying this file.')
      try {
        await accepted(await send(`${api}/drive/items/${encodeURIComponent(temp.id)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: destName, '@name.conflictBehavior': 'replace' }),
        }), 'a copy')
      } catch (error) {
        const current = await send(`${api}/drive/items/${encodeURIComponent(temp.id)}?$select=name`)
          .then(res => (res.ok ? res.json() as Promise<Item> : null))
          .catch(() => null)
        if (current?.name === tempName) {
          await send(`${api}/drive/items/${encodeURIComponent(temp.id)}/permanentDelete`, { method: 'POST' }).catch(() => {})
        }
        throw error
      }
      return null
    },
    move: async (from: string, to: string, size: number) => {
      const api = await baseOf()
      const isIt = (item: Item | null) => Boolean(item?.file) && item?.size === size
      const item = await metaOf(api, from)
      if (item && isIt(item)) return moveTo(api, item.id, from, to)
      if (isIt(await metaOf(api, to))) return null
      throw failure('not-found', `${from} is not in OneDrive.`)
    },
    moveFolder: async (from: string, to: string) => {
      const api = await baseOf()
      const item = await metaOf(api, from)
      if (item?.folder) return moveTo(api, item.id, from, to)
      if ((await metaOf(api, to))?.folder) return null
      throw failure('not-found', `${from} is not in OneDrive.`)
    },
    list: async (prefix: string) => {
      const api = await baseOf()
      const normalized = split(prefix.startsWith('/') ? prefix.slice(1) : prefix).join('/')
      return walk(api, itemUrl(api, segmentsOf(prefix), '/children?$top=1000&$select=id,name,size,folder,file,lastModifiedDateTime'), normalized)
    },
    begin: async (path: string, total: number) => {
      const api = await baseOf()
      const prev = await metaOf(api, path)
      if (prev && !prev.file) throw unavailable('OneDrive cannot put a file where a folder sits.')
      if (total === 0) return JSON.stringify({ path, total: 0, url: null, prevTag: null } satisfies Handle)
      const prevTag = tagOf(prev)
      const response = await accepted(await send(itemUrl(api, segmentsOf(path), '/createUploadSession'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ item: { '@name.conflictBehavior': 'replace' } }),
      }), 'a new upload')
      const data = await response.json() as { uploadUrl?: unknown }
      if (!isContentUrl(data.uploadUrl)) throw unavailable('OneDrive started no upload.')
      return JSON.stringify({ path, total, url: data.uploadUrl, prevTag } satisfies Handle)
    },
    write: async (upload: string, offset: number, data: Uint8Array) => {
      const handle = handleOf(upload)
      if (!handle.url) throw unavailable('An empty upload takes no data.')
      const last = offset + data.byteLength - 1
      const response = await sessionFetch(handle.url, {
        method: 'PUT',
        headers: { 'content-range': `bytes ${offset}-${last}/${handle.total}` },
        body: data as Uint8Array<ArrayBuffer>,
      })
      if (response.status === 202) {
        const body = await response.json().catch(() => null) as { nextExpectedRanges?: unknown } | null
        const expected = nextRangeOf(body?.nextExpectedRanges)
        if (expected === null) throw unavailable('OneDrive answered something Drive does not read.')
        if (expected !== last + 1) throw unavailable(`OneDrive holds ${expected} bytes of this upload.`)
        return null
      }
      if (response.status === 200 || response.status === 201) {
        await response.json().catch(() => null)
        finished.add(handle.url)
        return null
      }
      throw await refusal(response, 'this upload')
    },
    offset: async (upload: string) => {
      const handle = handleOf(upload)
      if (!handle.url) return 0
      const response = await sessionFetch(handle.url)
      if (response.status === 404 || response.status === 410) {
        if (await landed(handle)) return handle.total
        throw failure('not-found', 'This upload is no longer open.')
      }
      const body = await (await accepted(response, 'this upload')).json().catch(() => null) as { nextExpectedRanges?: unknown } | null
      const expected = nextRangeOf(body?.nextExpectedRanges)
      if (expected === null) throw unavailable('OneDrive answered something Drive does not read.')
      return expected
    },
    commit: async (upload: string) => {
      const handle = handleOf(upload)
      if (!handle.url) {
        const api = await baseOf()
        await accepted(await send(itemUrl(api, segmentsOf(handle.path), '/content'), {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: new Uint8Array(0),
        }), 'a new file')
        return null
      }
      if (finished.delete(handle.url)) return null
      const response = await sessionFetch(handle.url)
      if (response.status === 404 || response.status === 410) {
        if (await landed(handle)) return null
        throw unavailable('This upload is not complete.')
      }
      const body = await (await accepted(response, 'this upload')).json().catch(() => null) as { nextExpectedRanges?: unknown } | null
      const expected = nextRangeOf(body?.nextExpectedRanges)
      if (expected === null || expected !== handle.total) throw unavailable('This upload is not complete.')
      return null
    },
    abort: async (upload: string) => {
      const { url } = handleOf(upload)
      if (url) {
        finished.delete(url)
        await sessionFetch(url, { method: 'DELETE' }).catch(() => {})
      }
      return null
    },
    ping: async () => null,
  }

  const fail = (id: number, error: unknown) => {
    const { code, message } = error as Partial<Failure>
    port.postMessage(typeof code === 'string' && typeof message === 'string'
      ? { id, ok: false, code, message }
      : { id, ok: false, code: 'unavailable', message: 'OneDrive answered something Drive does not read.' })
  }

  const open = (id: number, path: string, start: number, end: number) => {
    const opening = (async () => {
      const api = await baseOf()
      const meta = await send(itemUrl(api, segmentsOf(path), '?$select=id,size,file,@content.downloadUrl'))
      if (meta.status === 404) throw failure('not-found', `${path} is not in OneDrive.`)
      const item = await (await accepted(meta, path)).json() as Item
      if (!item.file || typeof item.size !== 'number') throw failure('not-found', `${path} is not in OneDrive.`)
      const from = Math.min(start, item.size)
      const to = Math.min(end, item.size)
      if (from >= to) return null
      const downloadUrl = item['@content.downloadUrl']
      if (!isContentUrl(downloadUrl)) throw unavailable('OneDrive gave an address it does not keep files at.')
      let response: Response
      try {
        response = await rawFetch(downloadUrl, { credentials: 'omit', headers: { range: `bytes=${from}-${to - 1}` } })
      } catch {
        throw unavailable('OneDrive could not read this file.')
      }
      const length = Number(response.headers.get('content-length') ?? Number.NaN)
      const given = response.headers.get('content-range')
      const range = /^bytes (\d+)-(\d+)\//.exec(given ?? '')
      const html = (response.headers.get('content-type') ?? '').includes('text/html')
      const asked = given === null ? length === to - from : Number(range?.[1]) === from && Number(range?.[2]) === to - 1
      const partial = response.status === 206 && asked
      const whole = response.status === 200 && from === 0 && length === to
      if (html || !(partial || whole) || !response.body) {
        void response.body?.cancel().catch(() => {})
        throw unavailable(`OneDrive answered ${response.status} while reading ${path}.`)
      }
      return { reader: response.body.getReader(), left: to - from }
    })()
    opening.catch(() => {})
    reads.set(id, { opening, rest: null })
  }

  const pull = async (id: number) => {
    const reading = reads.get(id)
    if (!reading) return
    try {
      const source = await reading.opening
      let chunk = reading.rest
      reading.rest = null
      if (!chunk) {
        const next = source ? await source.reader.read() : { done: true as const, value: undefined }
        if (next.done) {
          if (source && source.left > 0) throw unavailable('The file ended early.')
          reads.delete(id)
          return port.postMessage({ id, type: 'end' })
        }
        chunk = next.value
        if (!source || chunk.byteLength > source.left) throw unavailable('The file is longer than asked for.')
        source.left -= chunk.byteLength
      }
      if (chunk.byteLength > MIB) {
        reading.rest = chunk.subarray(MIB)
        chunk = chunk.subarray(0, MIB)
      }
      const data = chunk.slice()
      port.postMessage({ id, type: 'chunk', data }, [data.buffer])
    } catch (error) {
      reads.delete(id)
      void reading.opening.then(source => source?.reader.cancel()).catch(() => {})
      fail(id, error)
    }
  }

  const cancel = (id: number) => {
    const reading = reads.get(id)
    reads.delete(id)
    void reading?.opening.then(source => source?.reader.cancel()).catch(() => {})
  }

  port.onmessage = async event => {
    const message = event.data
    if (message.type === 'pull') return void pull(message.id)
    if (message.type === 'cancel') return cancel(message.id)
    if (message.op === 'open') return open(message.id, ...(message.args as [string, number, number]))
    const op = ops[message.op]
    if (!op) return fail(message.id, unavailable(`No operation ${message.op}.`))
    try {
      port.postMessage({ id: message.id, ok: true, value: await op(...(message.args as never[])) })
    } catch (error) {
      fail(message.id, error)
    }
  }
}

export const ONEDRIVE: SiteProvider = {
  id: 'onedrive',
  name: 'OneDrive',
  origin: 'https://onedrive.live.com',
  appUrl: 'https://onedrive.live.com/',
  blank: true,
  signInUrl: 'https://onedrive.live.com/?gologin=1',
  uploadChunk: 5 * 1_048_576,
  domains: [
    'onedrive.live.com',
    'login.live.com',
    'login.microsoftonline.com',
    'live.com',
    'api.onedrive.com',
    'storage.live.com',
    'microsoftpersonalcontent.com',
  ],
  signedIn: '[data-automationid="spartan-od-app-container"]',
  agent: onedriveAgent,
}
