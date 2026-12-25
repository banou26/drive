import type { WebDavAuth, WebDavConfig } from '../../domain/types'
import type { RawEntry, RawStore } from '../raw'

import { rawError } from '../raw'
import { brief, collect, drain, emptyStream, failure, lazyStream, MAX_BUFFERED, rangeOf, send, sendBody } from './http'
import { isStillAt } from './move'
import { probe } from './probe'
import { throughDisk } from './spool'
import { xmlAll, xmlText } from './xml'

const PROPS = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/>'
  + '<d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>'

const authorization = (auth: WebDavAuth): Record<string, string> => {
  if (!auth) return {}
  if ('token' in auth) return { authorization: `Bearer ${auth.token}` }
  const binary = Array.from(new TextEncoder().encode(`${auth.username}:${auth.password}`), byte => String.fromCharCode(byte)).join('')
  return { authorization: `Basic ${btoa(binary)}` }
}

const decodePath = (path: string) => path.split('/').map(segment => decodeURIComponent(segment)).join('/')

/** A longer stream goes through the disk where it can, since several are sent at a time. */
const IN_MEMORY = 32 * 1_048_576

/** One WebDAV collection, every request made by this browser. No browser sends every server a stream, so one is gathered first. */
export const createWebDavStore = (config: WebDavConfig): RawStore => {
  const auth = authorization(config.auth)
  const base = decodePath(new URL(config.url).pathname)
  const urlOf = (path: string) => `${config.url}${path.split('/').map(segment => encodeURIComponent(segment)).join('/')}`
  const made = new Set<string>()

  const call = (method: string, url: string, init: { headers?: Record<string, string>, body?: BodyInit, signal?: AbortSignal } = {}) =>
    send(url, { method, headers: { ...auth, ...init.headers }, body: init.body, signal: init.signal })

  const makeParents = async (path: string) => {
    const segments = path.split('/').slice(0, -1)
    for (let depth = 1; depth <= segments.length; depth++) {
      const folder = segments.slice(0, depth).join('/')
      if (made.has(folder)) continue
      const response = await call('MKCOL', `${urlOf(folder)}/`)
      drain(response)
      if (!response.ok && response.status !== 405) throw failure(response, 'MKCOL')
      made.add(folder)
    }
  }

  const propfind = async (url: string, depth: string, signal?: AbortSignal) => {
    const response = await call('PROPFIND', url, { headers: { depth, 'content-type': 'application/xml' }, body: PROPS, signal })
    if (response.status !== 207) throw failure(response, 'PROPFIND')
    return xmlAll(await response.text(), 'response').map(item => ({
      path: decodePath(new URL(xmlText(item, 'href') ?? '', config.url).pathname).slice(base.length).replace(/\/$/, ''),
      folder: /<(?:[\w-]+:)?collection\b/i.test(item),
      size: Number(xmlText(item, 'getcontentlength') ?? 0),
      modified: Date.parse(xmlText(item, 'getlastmodified') ?? '') || 0,
    }))
  }

  // HEAD is no use here: a host that compresses its answers gives the compressed length.
  const look = async (path: string) => {
    const [found] = await propfind(urlOf(path), '0', brief()).catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'not-found') return []
      throw error
    })
    return found
  }

  const size = async (path: string) => {
    const found = await look(path)
    return found && !found.folder ? found.size : null
  }

  const walk = async (folder: string): Promise<RawEntry[]> => {
    const url = folder ? `${urlOf(folder)}/` : config.url
    const found = await propfind(url, 'infinity').catch(async (error: unknown) => {
      if ((error as { code?: unknown }).code === 'not-found') return []
      const level = await propfind(url, '1')
      const below = await Promise.all(level.filter(item => item.folder && item.path !== folder).map(item => walk(item.path)))
      return [...level, ...below.flat().map(entry => ({ ...entry, folder: false }))]
    })
    return found.filter(item => !item.folder && item.path.startsWith(folder ? `${folder}/` : ''))
      .map(({ path, size, modified }) => ({ path, size, modified }))
  }

  /** `end` is the `/` that some hosts ask for behind a folder. */
  const transfer = async (method: 'COPY' | 'MOVE', from: string, to: string, createOnly = false, end = '') => {
    if (createOnly && await look(to)) throw rawError('exists', `${to} already exists`)
    await makeParents(to)
    const response = await call(method, `${urlOf(from)}${end}`, { headers: { destination: `${urlOf(to)}${end}`, overwrite: createOnly ? 'F' : 'T' } })
    drain(response)
    if (response.status === 412) throw rawError('exists', `${to} already exists`)
    // 207 names what stayed behind of a folder.
    if (!response.ok || response.status === 207) throw failure(response, method)
  }

  const store: Omit<RawStore, 'test'> = {
    put: async (path, data, options = {}) => {
      const { createOnly, signal, onProgress } = options
      if (createOnly && (await size(path)) !== null) throw rawError('exists', `${path} already exists`)
      const headers: Record<string, string> = createOnly ? { ...auth, 'if-none-match': '*' } : auth
      const upload = async (body: Blob) => {
        const request = () => sendBody(urlOf(path), { method: 'PUT', headers, body, signal }, onProgress)
        await makeParents(path)
        let response = await request()
        if (response.status === 409) {
          drain(response)
          made.clear()
          await makeParents(path)
          response = await request()
        }
        drain(response)
        if (response.status === 412) throw rawError('exists', `${path} already exists`)
        if (!response.ok) throw failure(response, 'PUT')
      }
      if (data instanceof Blob) await upload(data)
      else if (data.size <= IN_MEMORY || !await throughDisk(data, upload, signal)) await upload(new Blob([await collect(data, MAX_BUFFERED, signal)]))
      onProgress?.(data.size)
    },
    read: (path, start, end, signal) => {
      if (end <= start) return emptyStream()
      return lazyStream(async () => {
        const response = await call('GET', urlOf(path), { headers: { range: `bytes=${start}-${end - 1}` }, signal })
        if (!response.ok) throw failure(response, 'GET')
        return rangeOf(response, start, end)
      })
    },
    size,
    remove: async path => {
      const response = await call('DELETE', urlOf(path), { signal: brief() })
      drain(response)
      if (!response.ok && response.status !== 404) throw failure(response, 'DELETE')
    },
    copy: (from, to, options = {}) => transfer('COPY', from, to, options.createOnly),
    move: async (from, to, length) => {
      if (await isStillAt(size, from, to, length)) await transfer('MOVE', from, to, true)
    },
    moveFolder: async (from, to) => {
      // Some hosts answer 403 for a folder that is not there.
      if ((await look(from))?.folder) await transfer('MOVE', from, to, true, '/')
      else if (!(await look(to))?.folder) throw rawError('not-found', `${from} is gone`)
      made.clear()
    },
    list: prefix => walk(prefix),
  }
  return { ...store, test: () => probe(store) }
}
