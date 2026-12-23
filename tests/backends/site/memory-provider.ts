import type { SiteAgent, SiteProvider } from '../../../src/backends/site/agent'

import { SERVICE_ORIGIN } from '../../fake/memory-service'

type Listed = { id: string, name: string, folder: boolean, size: number, modified: number }

type Failure = { code: string, message: string }

/**
 * The reference agent: it speaks the memory service's API from inside its page and finds every path by listing. The API
 * is relative to the page, so the same agent works on the node fake's origin and under the e2e server's `/__site/`.
 */
export const memoryAgent: SiteAgent = (port, options) => {
  const API = 'api'
  const MIB = 1_048_576
  const folders = new Map<string, Promise<string>>()
  const reads = new Map<number, { opening: Promise<ReadableStreamDefaultReader<Uint8Array> | null>, rest: Uint8Array | null }>()

  const failure = (code: string, message: string): Failure => ({ code, message })
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`${API}${path}`, init)
    if (response.ok) return response
    if (response.status === 401) throw failure('signed-out', 'The service has no session.')
    if (response.status === 409 && init.method === 'PATCH') throw failure('exists', 'The name is taken.')
    throw failure(response.status === 404 ? 'not-found' : 'unavailable', `The service answered ${response.status}.`)
  }
  const send = async (path: string, method: string, body: unknown) =>
    (await request(path, { method, body: JSON.stringify(body) })).json()
  const split = (path: string) => (path === '' ? [] : path.split('/').filter(Boolean))
  const base = split(options.folder)
  const segmentsOf = (path: string) => (path.startsWith('/') ? split(path.slice(1)) : [...base, ...split(path)])

  const children = async (parent: string): Promise<Listed[]> =>
    (await (await request(`/children?parent=${encodeURIComponent(parent)}`)).json()).items
  const child = async (parent: string, name: string) => (await children(parent)).find(item => item.name === name) ?? null

  const folderAt = async (segments: string[], create: boolean): Promise<string | null> => {
    let parent = 'root'
    for (let at = 0; at < segments.length; at++) {
      const key = segments.slice(0, at + 1).join('/')
      const name = segments[at] ?? ''
      const known = folders.get(key)
      if (known) {
        parent = await known
        continue
      }
      if (!create) {
        const found = await child(parent, name)
        if (!found?.folder) return null
        parent = found.id
        continue
      }
      const from = parent
      const made = child(from, name).then(async found => found?.folder ? found.id : (await send('/folders', 'POST', { parent: from, name })).id as string)
      folders.set(key, made)
      made.catch(() => folders.delete(key))
      parent = await made
    }
    return parent
  }

  const itemAt = async (path: string) => {
    const segments = segmentsOf(path)
    const name = segments.pop() ?? ''
    const parent = await folderAt(segments, false)
    return parent ? child(parent, name) : null
  }

  const fileAt = async (path: string) => {
    const found = await itemAt(path)
    return found && !found.folder ? found : null
  }

  const parentFor = (path: string) => folderAt(segmentsOf(path).slice(0, -1), true)

  const moveTo = async (isIt: (item: Listed) => boolean, from: string, to: string) => {
    const [item, there] = [await itemAt(from), await itemAt(to)]
    if (item && isIt(item)) {
      await send(`/files/${item.id}`, 'PATCH', { parent: await parentFor(to), name: split(to).at(-1) })
      folders.clear()
    } else if (!there || !isIt(there)) {
      throw failure('not-found', `${from} is gone.`)
    }
    return null
  }

  const walk = async (folder: string, prefix: string): Promise<{ path: string, size: number, modified: number }[]> => {
    const found = await Promise.all((await children(folder)).map(async item => {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      return item.folder ? walk(item.id, path) : [{ path, size: item.size, modified: item.modified }]
    }))
    return found.flat()
  }

  const remove = async (file: Listed | null) => {
    if (file) await request(`/files/${file.id}`, { method: 'DELETE' }).catch((error: Failure) => {
      if (error.code !== 'not-found') throw error
    })
    return null
  }

  const ops: Record<string, (...args: never[]) => Promise<unknown>> = {
    whoami: async () => (await (await request('/me')).json()).name,
    size: async (path: string) => (await fileAt(path))?.size ?? null,
    remove: async (path: string) => remove(await fileAt(path)),
    removeFile: async (path: string, size: number) => {
      const file = await fileAt(path)
      return remove(file?.size === size ? file : null)
    },
    copy: async (from: string, to: string, createOnly: boolean) => {
      const file = await fileAt(from)
      if (!file) throw failure('not-found', `${from} is gone.`)
      if (createOnly && await fileAt(to)) throw failure('exists', `${to} exists.`)
      await send(`/files/${file.id}/copy`, 'POST', { parent: await parentFor(to), name: split(to).at(-1) })
      return null
    },
    move: (from: string, to: string, size: number) => moveTo(item => !item.folder && item.size === size, from, to),
    moveFolder: (from: string, to: string) => moveTo(item => item.folder, from, to),
    list: async (prefix: string) => {
      const folder = await folderAt(segmentsOf(prefix), false)
      const normalized = split(prefix.startsWith('/') ? prefix.slice(1) : prefix).join('/')
      return folder ? walk(folder, normalized) : []
    },
    begin: async (path: string, size: number) =>
      (await send('/uploads', 'POST', { parent: await parentFor(path), name: split(path).at(-1), size })).upload,
    write: async (upload: string, offset: number, data: Uint8Array) => {
      await request(`/uploads/${upload}`, { method: 'PUT', headers: { 'content-range': `bytes ${offset}-${offset + data.byteLength - 1}/*` }, body: data as Uint8Array<ArrayBuffer> })
      return null
    },
    commit: async (upload: string) => {
      await request(`/uploads/${upload}/commit`, { method: 'POST' })
      return null
    },
    offset: async (upload: string) => (await (await request(`/uploads/${upload}`)).json()).received,
    ping: async () => null,
    abort: async (upload: string) => {
      await request(`/uploads/${upload}`, { method: 'DELETE' }).catch(() => {})
      return null
    },
  }

  const fail = (id: number, error: unknown) => {
    const { code, message } = error as Partial<Failure>
    port.postMessage({ id, ok: false, code: code ?? 'unavailable', message: message ?? String(error) })
  }

  const open = (id: number, path: string, start: number, end: number) => {
    const opening = start >= end
      ? Promise.resolve(null)
      : fileAt(path).then(async file => {
        if (!file) throw failure('not-found', `${path} is gone.`)
        const response = await request(`/files/${file.id}`, { headers: { range: `bytes=${start}-${end - 1}` } })
        return response.body?.getReader() ?? null
      })
    opening.catch(() => {})
    reads.set(id, { opening, rest: null })
  }

  const pull = async (id: number) => {
    const reading = reads.get(id)
    if (!reading) return
    try {
      const reader = await reading.opening
      let chunk = reading.rest
      reading.rest = null
      if (!chunk) {
        const next = reader ? await reader.read() : { done: true as const, value: undefined }
        if (next.done) {
          reads.delete(id)
          return port.postMessage({ id, type: 'end' })
        }
        chunk = next.value
      }
      if (chunk.byteLength > MIB) {
        reading.rest = chunk.subarray(MIB)
        chunk = chunk.subarray(0, MIB)
      }
      const data = chunk.slice()
      port.postMessage({ id, type: 'chunk', data }, [data.buffer])
    } catch (error) {
      reads.delete(id)
      fail(id, error)
    }
  }

  const cancel = (id: number) => {
    const reading = reads.get(id)
    reads.delete(id)
    void reading?.opening.then(reader => reader?.cancel()).catch(() => {})
  }

  port.onmessage = async event => {
    const message = event.data
    if (message.type === 'pull') return pull(message.id)
    if (message.type === 'cancel') return cancel(message.id)
    if (message.op === 'open') return open(message.id, ...(message.args as [string, number, number]))
    const op = ops[message.op]
    if (!op) return fail(message.id, failure('unavailable', `No operation ${message.op}.`))
    try {
      port.postMessage({ id: message.id, ok: true, value: await op(...(message.args as never[])) })
    } catch (error) {
      fail(message.id, error)
    }
  }
}

export const MEMORY_PROVIDER: SiteProvider = {
  id: 'memory',
  name: 'Memory Files',
  origin: SERVICE_ORIGIN,
  appUrl: `${SERVICE_ORIGIN}/app`,
  native: true,
  signInUrl: `${SERVICE_ORIGIN}/sign-in`,
  domains: ['files.example.test'],
  signedIn: '#account',
  agent: memoryAgent,
}
