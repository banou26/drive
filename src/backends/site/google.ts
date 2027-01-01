import type { SiteAgent, SiteProvider } from './agent'

import { siteError } from './protocol'

/**
 * The agent in an empty page at drive.google.com. It speaks Drive's own web API on clients6.google.com with the page's
 * cookies, signing each request with the SAPISID hashes Drive's web app sends. Everything lives under the folder
 * `options.folder` in the root. Google allows many items of one title in a folder, so a folder segment is the set of
 * every folder of that title under the set before it (new items go in the oldest), and a file is the newest of its
 * title in that set. File bytes sit on drive.usercontent.google.com, which this page cannot read: `open` refuses,
 * `locate` names the file and `unlock` asks Drive for an address its reader can use.
 */
export const googleAgent: SiteAgent = (port, options) => {
  type Item = { id: string, title: string, mimeType: string, fileSize?: string, createdDate: string, parents?: { id: string }[] }
  type Failure = { code: string, message: string }
  type Handle = { path: string, title: string, parent: string, total: number, createOnly: boolean, location: string | null }

  const DRIVE = 'https://drive.google.com'
  const API = 'https://clients6.google.com/drive/v2internal'
  const UPLOAD = 'https://clients6.google.com/upload/drive/v2internal/files?uploadType=resumable'
  const UC = 'https://drive.usercontent.google.com/uc'
  const FOLDER = 'application/vnd.google-apps.folder'
  const FIELDS = 'items(id,title,mimeType,fileSize,createdDate,parents(id)),nextPageToken'
  const HASHES = [['SAPISID', 'SAPISIDHASH'], ['__Secure-1PAPISID', 'SAPISID1PHASH'], ['__Secure-3PAPISID', 'SAPISID3PHASH']]
  const FULL = ['quotaExceeded', 'storageQuotaExceeded']
  const RATE = ['rateLimitExceeded', 'userRateLimitExceeded']

  const failure = (code: string, message: string): Failure => ({ code, message })
  const signedOut = () => failure('signed-out', 'Google Drive is signed out.')
  const unavailable = (message: string) => failure('unavailable', message)

  let key: Promise<string> | null = null
  let root: Promise<string> | null = null
  const folders = new Map<string, Promise<string[]>>()
  const finished = new Map<string, string>()

  const cookies = (): Record<string, string> => Object.fromEntries(document.cookie.split(/;\s*/).filter(Boolean).map(pair => {
    const at = pair.indexOf('=')
    return [pair.slice(0, at), pair.slice(at + 1)]
  }))

  const myDrive = (redirect: RequestRedirect) => fetch(`${DRIVE}/drive/my-drive`, { credentials: 'include', redirect })

  // The page holds eight keys; only the one Drive's web app uses for its own API is accepted by it.
  const loadKey = async () => {
    const jar = cookies()
    if (!jar.SAPISID && !jar['__Secure-3PAPISID']) throw signedOut()
    let response: Response
    try {
      response = await myDrive('follow')
    } catch {
      // A redirect to the sign-in host is cross-origin and readable by nobody here, so it fails the request.
      const probe = await myDrive('manual').catch(() => null)
      throw probe?.type === 'opaqueredirect' ? signedOut() : unavailable('Google Drive could not be reached.')
    }
    if (response.status === 429 || response.status >= 500) throw unavailable(`Google Drive is busy (${response.status}).`)
    if (!response.ok || new URL(response.url).host !== 'drive.google.com') throw signedOut()
    const html = await response.text()
    const found = /"yLTeS"\s*:\s*"(AIza[A-Za-z0-9_-]{35})"/.exec(html)
      ?? /"(AIza[A-Za-z0-9_-]{35})"\s*,\s*"https:\/\/drivemetadata\.clients6\.google\.com"/.exec(html)
    if (!found?.[1]) throw unavailable('Google Drive answered a page Drive does not read.')
    return found[1]
  }

  const keyOf = () => {
    if (key) return key
    const loading = loadKey()
    key = loading
    loading.catch(() => {
      if (key === loading) key = null
    })
    return loading
  }

  const sha1 = async (text: string) =>
    [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)))].map(byte => byte.toString(16).padStart(2, '0')).join('')

  const authorization = async () => {
    const jar = cookies()
    const now = Math.floor(Date.now() / 1000)
    const parts: string[] = []
    for (const [cookie = '', scheme] of HASHES) {
      const value = jar[cookie]
      if (value) parts.push(`${scheme} ${now}_${await sha1(`${now} ${value} ${DRIVE}`)}`)
    }
    if (parts.length === 0) throw signedOut()
    return parts.join(' ')
  }

  // Never an X-Origin header: the API answers 400 to it from here.
  const send = async (url: string, init: RequestInit, keyed: boolean, again = true): Promise<Response> => {
    const target = new URL(url)
    if (keyed) target.searchParams.set('key', await keyOf())
    let response: Response
    try {
      response = await fetch(target.href, {
        ...init,
        credentials: 'include',
        headers: { ...init.headers as Record<string, string>, authorization: await authorization(), 'x-goog-authuser': '0' },
      })
    } catch {
      throw unavailable('Google Drive could not be reached.')
    }
    if (response.status !== 401) return response
    if (!again) throw signedOut()
    key = null
    await keyOf()
    return send(url, init, keyed, false)
  }

  const refusal = async (response: Response, what: string): Promise<Failure> => {
    let reasons: string[] = []
    try {
      reasons = ((await response.json()).error?.errors ?? []).map((each: { reason?: string }) => each.reason ?? '')
    } catch {}
    const { status } = response
    if (status === 404 || status === 410) return failure('not-found', `Google Drive does not know ${what}.`)
    if (reasons.some(reason => FULL.includes(reason))) return unavailable('Google Drive storage is full.')
    if (status === 429 || status >= 500 || (status === 403 && reasons.some(reason => RATE.includes(reason)))) {
      return unavailable(`Google Drive is busy (${status}).`)
    }
    if (status === 403) return failure('denied', `Google Drive refused ${what}.`)
    return unavailable(`Google Drive answered ${status} to ${what}.`)
  }

  const accepted = async (response: Response, what: string) => {
    if (!response.ok) throw await refusal(response, what)
    return response
  }

  const api = async (path: string, what: string, method = 'GET', body?: unknown) => {
    const init: RequestInit = body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    return (await accepted(await send(`${API}${path}`, init, true), what)).json()
  }

  const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
  const within = (parents: string[]) => `(${parents.map(id => `${quote(id)} in parents`).join(' or ')})`
  const oldest = (a: Item, b: Item) => Date.parse(a.createdDate) - Date.parse(b.createdDate) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

  const query = async (q: string): Promise<Item[]> => {
    const items: Item[] = []
    let token = ''
    do {
      const params = new URLSearchParams({ q: `trashed = false and ${q}`, fields: FIELDS, maxResults: '1000' })
      if (token) params.set('pageToken', token)
      const page = await api(`/files?${params}`, 'a listing')
      items.push(...(page.items ?? []))
      token = page.nextPageToken ?? ''
    } while (token)
    return items
  }

  const account = () => api(`/about?fields=${encodeURIComponent('user(permissionId),rootFolderId')}`, 'the account')

  const whoami = async () => {
    const answer = await account()
    root = Promise.resolve(answer.rootFolderId ?? 'root')
    return answer.user.permissionId as string
  }

  const rootOf = () => {
    if (root) return root
    const asking = account().then(answer => (answer.rootFolderId ?? 'root') as string)
    root = asking
    asking.catch(() => {
      if (root === asking) root = null
    })
    return asking
  }

  const split = (path: string) => (path === '' ? [] : path.split('/').filter(Boolean))
  const base = split(options.folder)
  const WALK_CONCURRENCY = 6
  const WALK_BATCH_PARENTS = 20
  const WALK_MAX_FILES = 5_000

  // Google compares a title without its case.
  const spelled = (items: Item[], title: string) => {
    const exact = items.filter(item => item.title === title)
    return exact.length > 0 ? exact : items
  }

  const foldersNamed = async (parents: string[], title: string) =>
    spelled(await query(`mimeType = ${quote(FOLDER)} and title = ${quote(title)} and ${within(parents)}`), title).sort(oldest)

  const foldersIn = async (parents: string[], title: string) => (await foldersNamed(parents, title)).map(item => item.id)

  // Asked again on every lookup, so a folder another device made since is seen.
  const folderSet = async (segments: string[]) => {
    let parents = [await rootOf()]
    for (const title of segments) {
      parents = await foldersIn(parents, title)
      if (parents.length === 0) break
    }
    return parents
  }

  // Remembered, and one creation shared by concurrent calls, so this page never makes one folder twice.
  const ensure = (segments: string[]): Promise<string[]> => {
    const id = `/${segments.join('/')}`
    const known = folders.get(id)
    if (known) return known
    const making = (async () => {
      if (segments.length === 0) return [await rootOf()]
      const parents = await ensure(segments.slice(0, -1))
      const title = segments[segments.length - 1] ?? ''
      const found = await foldersIn(parents, title)
      if (found.length > 0) return found
      return [(await api('/files', 'a new folder', 'POST', { title, mimeType: FOLDER, parents: [{ id: parents[0] }] })).id as string]
    })()
    folders.set(id, making)
    making.catch(() => {
      if (folders.get(id) === making) folders.delete(id)
    })
    return making
  }

  const into = async <T>(segments: string[], run: (parent: string) => Promise<T>): Promise<T> => {
    try {
      return await run((await ensure(segments))[0] ?? '')
    } catch (error) {
      if ((error as Failure).code !== 'not-found') throw error
      folders.clear()
      return run((await ensure(segments))[0] ?? '')
    }
  }

  const where = (path: string) => {
    const rooted = path.startsWith('/')
    const segments = split(rooted ? path.slice(1) : path)
    const title = segments.pop() ?? ''
    return { title, dirs: rooted ? segments : [...base, ...segments] }
  }

  // Newest first; an item without a size, such as a Google document, is not a file here.
  const filesAt = async (path: string) => {
    const { title, dirs } = where(path)
    const parents = await folderSet(dirs)
    if (parents.length === 0) return []
    const items = await query(`mimeType != ${quote(FOLDER)} and title = ${quote(title)} and ${within(parents)}`)
    return spelled(items.filter(item => item.fileSize !== undefined), title).sort(oldest).reverse()
  }

  const foldersAt = async (path: string) => {
    const { title, dirs } = where(path)
    const parents = await folderSet(dirs)
    return parents.length === 0 ? [] : foldersNamed(parents, title)
  }

  /** Google keeps several items of one name in a folder, so what is at `to` is looked at here. */
  const moveTo = async (items: Item[], from: string, to: string) => {
    const [source, target] = [where(from), where(to)]
    const patch = (parent?: string) => Promise.all(items.map(({ id, parents = [] }) => {
      const params = new URLSearchParams({ modifiedDateBehavior: 'noChange' })
      if (parent) {
        params.set('addParents', parent)
        params.set('removeParents', parents.map(each => each.id).join(','))
      }
      return api(`/files/${encodeURIComponent(id)}?${params}`, 'a move', 'PATCH', { title: target.title })
    }))
    if (source.dirs.join('/') === target.dirs.join('/')) return patch()
    // The folder that this page remembers there can have another name by now.
    const [parent] = await folderSet(target.dirs)
    return parent ? patch(parent) : into(target.dirs, patch)
  }

  const removeAll = (ids: string[]) =>
    Promise.all(ids.map(async id => {
      const response = await send(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' }, true)
      if (!response.ok && response.status !== 404) throw await refusal(response, 'a removal')
    }))

  // Only what is older than `id`: two pages racing on one path each keep the newer file, never neither. At a path that
  // was free, one of another size is another file, which the person or another device put there meanwhile.
  const removeOlder = async ({ path, createOnly }: Handle, id: string) => {
    const found = await filesAt(path)
    const kept = found.find(item => item.id === id)
    if (!kept) return
    const older = found.filter(item => oldest(item, kept) < 0 && (!createOnly || item.fileSize === kept.fileSize))
    await removeAll(older.map(item => item.id))
  }

  const walk = async (
    rootParents: string[],
    rootPrefix: string,
    onBatch?: (entries: { path: string, size: number, modified: number }[]) => void,
  ): Promise<{ path: string, size: number, modified: number }[]> => {
    const out: { path: string, size: number, modified: number }[] = []
    const queue: Array<{ parents: string[], prefix: string }> = [{ parents: rootParents, prefix: rootPrefix }]
    let at = 0
    const worker = async () => {
      while (at < queue.length && out.length < WALK_MAX_FILES) {
        const batch: Array<{ parents: string[], prefix: string }> = []
        const parentIds: string[] = []
        const seenParents = new Set<string>()
        while (at < queue.length) {
          const next = queue[at]
          if (!next) break
          const additions = next.parents.filter(id => !seenParents.has(id))
          if (batch.length > 0 && parentIds.length + additions.length > WALK_BATCH_PARENTS) break
          at++
          batch.push(next)
          for (const id of additions) {
            seenParents.add(id)
            parentIds.push(id)
          }
        }
        if (batch.length === 0) break
        const children = await query(within(parentIds))
        let buckets: Item[][]
        if (batch.length === 1) {
          buckets = [children]
        } else {
          buckets = batch.map(() => [])
          const byParent = new Map<string, number[]>()
          batch.forEach((entry, index) => {
            for (const parent of entry.parents) {
              const list = byParent.get(parent)
              if (list) list.push(index)
              else byParent.set(parent, [index])
            }
          })
          for (const item of children) {
            const matched = new Set<number>()
            for (const ref of item.parents ?? []) {
              const indices = byParent.get(ref.id)
              if (!indices) continue
              for (const index of indices) matched.add(index)
            }
            for (const index of matched) buckets[index]?.push(item)
          }
        }
        const added: { path: string, size: number, modified: number }[] = []
        for (let index = 0; index < batch.length; index++) {
          const next = batch[index]
          const items = buckets[index] ?? []
          if (!next) continue
          const subfolders = new Map<string, Item[]>()
          const files = new Map<string, Item>()
          for (const item of items) {
            if (item.mimeType === FOLDER) subfolders.set(item.title, [...subfolders.get(item.title) ?? [], item])
            else if (item.fileSize !== undefined && (!files.has(item.title) || oldest(files.get(item.title) as Item, item) < 0)) files.set(item.title, item)
          }
          const join = (title: string) => (next.prefix ? `${next.prefix}/${title}` : title)
          for (const item of files.values()) {
            if (out.length >= WALK_MAX_FILES) break
            const entry = { path: join(item.title), size: Number(item.fileSize), modified: Date.parse(item.createdDate) }
            out.push(entry)
            added.push(entry)
          }
          for (const [title, items] of subfolders) {
            queue.push({ parents: items.sort(oldest).map(item => item.id), prefix: join(title) })
          }
        }
        if (added.length > 0) onBatch?.(added)
      }
    }
    while (at < queue.length && out.length < WALK_MAX_FILES) {
      await Promise.all(Array.from({ length: Math.min(WALK_CONCURRENCY, queue.length - at) }, worker))
    }
    return out
  }

  const listFiles = async (
    prefix: string,
    onBatch?: (entries: { path: string, size: number, modified: number }[]) => void,
  ) => {
    const rooted = prefix.startsWith('/')
    const sub = split(rooted ? prefix.slice(1) : prefix)
    const parents = await folderSet(rooted ? sub : [...base, ...sub])
    return parents.length === 0 ? [] : walk(parents, sub.join('/'), onBatch)
  }

  const handleOf = (upload: string) => JSON.parse(upload) as Handle

  const heldOf = (response: Response) => {
    const range = /^bytes=0-(\d+)$/.exec(response.headers.get('range') ?? '')
    return range ? Number(range[1]) + 1 : 0
  }

  const state = (handle: Handle & { location: string }) =>
    send(handle.location, { method: 'PUT', headers: { 'content-range': `bytes */${handle.total}` } }, false)

  const ops: Record<string, (...args: never[]) => Promise<unknown>> = {
    whoami,
    size: async (path: string) => {
      const [newest] = await filesAt(path)
      return newest ? Number(newest.fileSize) : null
    },
    locate: async (path: string) => {
      const [newest] = await filesAt(path)
      return newest ? { id: newest.id, size: Number(newest.fileSize) } : null
    },
    unlock: async (reference: { id: string, size: number }) => {
      const jar = cookies()
      if (!jar.SAPISID && !jar['__Secure-3PAPISID']) throw signedOut()
      let response: Response
      try {
        response = await fetch(`${UC}?id=${encodeURIComponent(reference.id)}&authuser=0&export=download`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'x-drive-first-party': 'DriveWebUi', 'x-json-requested': 'true' },
        })
      } catch {
        throw unavailable('Google Drive did not open this file.')
      }
      if (response.status === 401) throw signedOut()
      const text = await (await accepted(response, 'this file')).text()
      const answer = JSON.parse(text.replace(/^\)\]\}'[^\n]*\n/, '')) as { downloadUrl?: unknown }
      if (typeof answer.downloadUrl !== 'string') throw unavailable('Google Drive did not open this file.')
      return { id: reference.id, size: reference.size, url: answer.downloadUrl }
    },
    remove: async (path: string) => {
      await removeAll((await filesAt(path)).map(item => item.id))
      return null
    },
    removeFile: async (path: string, size: number, forGood: boolean) => {
      const item = (await filesAt(path)).find(each => Number(each.fileSize) === size)
      if (item && forGood) await removeAll([item.id])
      else if (item) await accepted(await send(`${API}/files/${encodeURIComponent(item.id)}/trash`, { method: 'POST' }, true), 'a removal')
      return null
    },
    copy: async (from: string, to: string, createOnly: boolean) => {
      const [source] = await filesAt(from)
      if (!source) throw failure('not-found', `${from} is not in Google Drive.`)
      const existing = await filesAt(to)
      if (createOnly && existing.length > 0) throw failure('exists', `${to} exists.`)
      const { title, dirs } = where(to)
      const copied = await into(dirs, parent => api(`/files/${encodeURIComponent(source.id)}/copy`, 'a copy', 'POST', { title, parents: [{ id: parent }] }))
      await removeAll(existing.map(item => item.id).filter(id => id !== copied.id))
      return null
    },
    move: async (from: string, to: string, size: number) => {
      const isIt = (item: Item) => Number(item.fileSize) === size
      const [item, there] = [(await filesAt(from)).find(isIt), await filesAt(to)]
      if (!item && there.some(isIt)) return null
      if (!item) throw failure('not-found', `${from} is not in Google Drive.`)
      if (there.length > 0) throw failure('exists', `${to} exists.`)
      await moveTo([item], from, to)
      return null
    },
    moveFolder: async (from: string, to: string) => {
      const [items, there] = [await foldersAt(from), await foldersAt(to)]
      if (items.length === 0 && there.length > 0) return null
      if (items.length === 0) throw failure('not-found', `${from} is not in Google Drive.`)
      if (there.length > 0) throw failure('exists', `${to} exists.`)
      await moveTo(items, from, to)
      folders.clear()
      return null
    },
    list: (prefix: string) => listFiles(prefix),
    begin: async (path: string, total: number, createOnly: boolean) => {
      const { title, dirs } = where(path)
      if (total === 0) return JSON.stringify({ path, title, parent: (await ensure(dirs))[0] ?? '', total, createOnly, location: null } satisfies Handle)
      return into(dirs, async parent => {
        const response = await accepted(await send(UPLOAD, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(total) },
          body: JSON.stringify({ title, parents: [{ id: parent }] }),
        }, true), 'a new upload')
        const location = response.headers.get('location')
        if (!location) throw unavailable('Google Drive started no upload.')
        return JSON.stringify({ path, title, parent, total, createOnly, location } satisfies Handle)
      })
    },
    write: async (upload: string, offset: number, data: Uint8Array) => {
      const handle = handleOf(upload)
      if (!handle.location) throw unavailable('An empty upload takes no data.')
      const last = offset + data.byteLength - 1
      const response = await send(handle.location, { method: 'PUT', headers: { 'content-range': `bytes ${offset}-${last}/${handle.total}` }, body: data as Uint8Array<ArrayBuffer> }, false)
      if (response.status === 308) {
        if (heldOf(response) !== last + 1) throw unavailable(`Google Drive holds ${heldOf(response)} bytes of this upload.`)
        return null
      }
      const file = await (await accepted(response, 'this upload')).json() as { id: string }
      finished.set(handle.location, file.id)
      // Done again by `commit`; here too, so a page replaced before it leaves no older file behind.
      await removeOlder(handle, file.id).catch(() => {})
      return null
    },
    offset: async (upload: string) => {
      const handle = handleOf(upload)
      if (!handle.location) return 0
      const response = await state({ ...handle, location: handle.location })
      if (response.status === 308) return heldOf(response)
      // A finished upload answers its file: every byte is held, and `commit` finds the file through the same query.
      if (response.ok) return handle.total
      if (response.status === 404 || response.status === 410) throw failure('not-found', 'This upload is no longer open.')
      throw await refusal(response, 'this upload')
    },
    commit: async (upload: string) => {
      const handle = handleOf(upload)
      let id = handle.location ? finished.get(handle.location) : undefined
      if (!handle.location) {
        const create = (parent: string) => api('/files', 'a new file', 'POST', { title: handle.title, mimeType: 'application/octet-stream', parents: [{ id: parent }] })
        const made = await create(handle.parent).catch((error: Failure) => {
          if (error.code !== 'not-found') throw error
          return into(where(handle.path).dirs, create)
        })
        id = made.id as string
      } else if (!id) {
        const response = await state({ ...handle, location: handle.location })
        if (response.status === 308) throw unavailable('This upload is not complete.')
        id = (await (await accepted(response, 'this upload')).json()).id as string
      }
      // The file is there by now. Where its path was free nothing older has to go, and failing would store it a second time.
      await removeOlder(handle, id).catch((error: unknown) => {
        if (!handle.createOnly) throw error
      })
      if (handle.location) finished.delete(handle.location)
      return null
    },
    abort: async (upload: string) => {
      const { location } = handleOf(upload)
      if (location) await send(location, { method: 'DELETE' }, false).catch(() => {})
      return null
    },
    ping: async () => null,
  }

  // Only this agent's own failures carry their words out; anything else (a body that does not parse) says nothing of what it read.
  const fail = (id: number, error: unknown) => {
    const { code, message } = error as Partial<Failure>
    port.postMessage(typeof code === 'string' && typeof message === 'string'
      ? { id, ok: false, code, message }
      : { id, ok: false, code: 'unavailable', message: 'Google Drive answered something Drive does not read.' })
  }

  const opened = new Set<number>()

  port.onmessage = async event => {
    const message = event.data
    if (message.type === 'pull') {
      if (opened.delete(message.id)) fail(message.id, unavailable('Google Drive files are read from their own address.'))
      return
    }
    if (message.type === 'cancel') return void opened.delete(message.id)
    if (message.op === 'open') return void opened.add(message.id)
    if (message.op === 'list') {
      try {
        const prefix = (message.args as [string])[0]
        const value = await listFiles(prefix, entries => port.postMessage({ id: message.id, type: 'progress', entries }))
        port.postMessage({ id: message.id, ok: true, value })
      } catch (error) {
        fail(message.id, error)
      }
      return
    }
    const op = ops[message.op]
    if (!op) return fail(message.id, unavailable(`No operation ${message.op}.`))
    try {
      port.postMessage({ id: message.id, ok: true, value: await op(...(message.args as never[])) })
    } catch (error) {
      fail(message.id, error)
    }
  }
}

const USERCONTENT = 'https://drive.usercontent.google.com'

/**
 * The address of a file's bytes. A reference `unlock` answered carries the address Drive gave, taken only on
 * https at drive.usercontent.google.com, under docs.googleusercontent.com, or on a Drive file host such as
 * doc-0s-8k-docs.googleusercontent.com, since the reader sends cookies there.
 */
const DRIVE_FILES = /^doc-[0-9a-z]{2}-[0-9a-z]{2}-docs\.googleusercontent\.com$/

const readerUrl = (reference: unknown) => {
  const { id, url } = reference as { id: string, url?: string }
  if (url === undefined) return `${USERCONTENT}/download?id=${encodeURIComponent(id)}&export=download&authuser=0&confirm=t`
  const parsed = URL.canParse(url) ? new URL(url) : null
  const host = parsed?.host ?? ''
  if (parsed?.protocol !== 'https:' || !(host === 'drive.usercontent.google.com' || host.endsWith('.docs.googleusercontent.com') || DRIVE_FILES.test(host))) {
    throw siteError('unavailable', 'Google Drive gave an address it does not keep files at.')
  }
  return parsed.href
}

/** The picture of the account in the bar on top of Google's pages, which nobody sees who is signed out. */
export const ACCOUNT_PICTURE = '#gb a[role="button"] img, img.gbii'

export const GOOGLE_DRIVE: SiteProvider = {
  id: 'google-drive',
  name: 'Google Drive',
  origin: 'https://drive.google.com',
  appUrl: 'https://drive.google.com/drive/my-drive',
  blank: true,
  signInUrl: 'https://accounts.google.com/ServiceLogin?continue=https://drive.google.com/drive/my-drive',
  signInWith: 'google',
  domains: [
    'drive.google.com',
    'clients6.google.com',
    'drivefrontend-pa.clients6.google.com',
    'drive.usercontent.google.com',
    'accounts.google.com',
    'google.com',
    'googleusercontent.com',
  ],
  signedIn: `button[guidedhelpid="new_menu_button"], ${ACCOUNT_PICTURE}`,
  agent: googleAgent,
  reader: { origin: USERCONTENT, url: readerUrl },
}
