import type { WebDavAuth, WebDavConfig } from '../../domain/types'
import type { RawEntry, RawStore } from '../raw'

import { rawError } from '../raw'
import { brief, collect, drain, emptyStream, failure, lazyStream, MAX_BUFFERED, rangeOf, send } from './http'
import { probe } from './probe'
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

/** One WebDAV collection, every request made by this browser. A stream put is held in memory, up to `MAX_BUFFERED`. */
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
  const size = async (path: string) => {
    const found = await propfind(urlOf(path), '0', brief()).catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'not-found') return []
      throw error
    })
    return found[0] && !found[0].folder ? found[0].size : null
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

  const store: Omit<RawStore, 'test'> = {
    put: async (path, data, options = {}) => {
      const { createOnly, signal, onProgress } = options
      if (createOnly && (await size(path)) !== null) throw rawError('exists', `${path} already exists`)
      const body = data instanceof Blob ? data : await collect(data, MAX_BUFFERED, signal)
      const headers: Record<string, string> = createOnly ? { 'if-none-match': '*' } : {}
      await makeParents(path)
      let response = await call('PUT', urlOf(path), { headers, body, signal })
      if (response.status === 409) {
        drain(response)
        made.clear()
        await makeParents(path)
        response = await call('PUT', urlOf(path), { headers, body, signal })
      }
      drain(response)
      if (response.status === 412) throw rawError('exists', `${path} already exists`)
      if (!response.ok) throw failure(response, 'PUT')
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
    copy: async (from, to, options = {}) => {
      if (options.createOnly && (await size(to)) !== null) throw rawError('exists', `${to} already exists`)
      await makeParents(to)
      const response = await call('COPY', urlOf(from), { headers: { destination: urlOf(to), overwrite: options.createOnly ? 'F' : 'T' } })
      drain(response)
      if (response.status === 412) throw rawError('exists', `${to} already exists`)
      if (!response.ok) throw failure(response, 'COPY')
    },
    list: prefix => walk(prefix),
  }
  return { ...store, test: () => probe(store) }
}
