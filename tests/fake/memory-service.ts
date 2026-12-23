import type { PageFetch } from './frames'

export const SERVICE_ORIGIN = 'https://files.example.test'

const PIECE = 65_536

type Item = { id: string, parent: string | null, name: string, folder: boolean, bytes: Uint8Array<ArrayBuffer>, modified: number }

type Upload = { parent: string, name: string, size: number, bytes: Uint8Array<ArrayBuffer>, received: number }

/**
 * A file service as its own web app would call it: folders and files by id, a session in a cookie, ranged GETs and
 * resumable upload sessions. It counts what it serves, so a test can see what the agent asked of it.
 */
export const createMemoryService = () => {
  const items = new Map<string, Item>([['root', { id: 'root', parent: null, name: '', folder: true, bytes: new Uint8Array(), modified: 1 }]])
  const uploads = new Map<string, Upload>()
  const state = {
    fetches: 0,
    writes: 0,
    writing: 0,
    mostWriting: 0,
    served: 0,
    ranges: [] as string[],
    /** Every ranged GET: the file's path, the range asked and the bytes served of it so far. */
    reads: [] as Array<{ path: string, start: number, end: number, served: number }>,
    cancelled: 0,
    /** Bytes taken by every write, a byte sent twice counted twice. */
    taken: 0,
    begins: 0,
    stalled: 0,
    /** Awaited inside every PUT of a chunk, with the count of writes so far; `hang` leaves it unanswered and untaken. */
    onWrite: null as null | ((count: number) => void | 'hang' | Promise<void | 'hang'>),
    /** Called once a write's bytes are taken, before it answers, with the count of writes so far. */
    onTaken: null as null | ((count: number) => void),
    /** Called inside every upload start, with the count of starts so far. */
    onBegin: null as null | ((count: number) => void),
    /** A request it matches is never answered. */
    stall: null as null | ((request: Request) => boolean),
  }
  let nextId = 1
  let clock = 1_700_000_000_000

  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
  const status = (code: number) => new Response(null, { status: code })
  const childrenOf = (parent: string) => [...items.values()].filter(item => item.parent === parent)
  const make = (parent: string, name: string, folder: boolean, bytes = new Uint8Array()) => {
    for (const same of childrenOf(parent).filter(item => item.name === name && !item.folder)) items.delete(same.id)
    const item = { id: `i${nextId++}`, parent, name, folder, bytes, modified: clock++ }
    items.set(item.id, item)
    return item
  }

  const serve = (item: Item, range: string | null) => {
    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null
    const start = match ? Number(match[1]) : 0
    const end = match ? Math.min(item.bytes.byteLength, Number(match[2]) + 1) : item.bytes.byteLength
    state.ranges.push(`${start}-${end}`)
    const read = { path: pathOf(item), start, end, served: 0 }
    state.reads.push(read)
    let at = start
    const body = new ReadableStream<Uint8Array>({
      pull: controller => {
        if (at >= end) return controller.close()
        const stop = Math.min(end, at + PIECE)
        controller.enqueue(item.bytes.slice(at, stop))
        state.served += stop - at
        read.served += stop - at
        at = stop
      },
      cancel: () => {
        state.cancelled++
      },
    }, { highWaterMark: 0 })
    return new Response(body, { status: match ? 206 : 200 })
  }

  const write = async (upload: Upload, range: string | null, request: Request) => {
    state.writes++
    state.writing++
    state.mostWriting = Math.max(state.mostWriting, state.writing)
    try {
      if (await state.onWrite?.(state.writes) === 'hang') return await new Promise<Response>(() => {})
      const offset = Number(/^bytes (\d+)-/.exec(range ?? '')?.[1] ?? -1)
      const bytes = new Uint8Array(await request.arrayBuffer())
      if (offset !== upload.received || offset + bytes.byteLength > upload.size) return status(409)
      upload.bytes.set(bytes, offset)
      upload.received += bytes.byteLength
      state.taken += bytes.byteLength
      state.onTaken?.(state.writes)
      return json({ received: upload.received })
    } finally {
      state.writing--
    }
  }

  const route = async (request: Request): Promise<Response> => {
    const { pathname, searchParams } = new URL(request.url)
    const parts = pathname.split('/').slice(2)
    const method = request.method
    if (pathname === '/api/me' && method === 'GET') return json({ name: 'me' })
    if (pathname === '/api/children' && method === 'GET') {
      const parent = searchParams.get('parent') ?? ''
      if (!items.get(parent)?.folder) return status(404)
      return json({ items: childrenOf(parent).map(({ id, name, folder, bytes, modified }) => ({ id, name, folder, size: bytes.byteLength, modified })) })
    }
    if (pathname === '/api/folders' && method === 'POST') {
      const { parent, name } = await request.json() as { parent: string, name: string }
      if (!items.get(parent)?.folder) return status(404)
      const found = childrenOf(parent).find(item => item.name === name && item.folder)
      return json({ id: (found ?? make(parent, name, true)).id })
    }
    if (parts[0] === 'files') {
      const item = items.get(parts[1] ?? '')
      if (item && method === 'PATCH') {
        const { parent, name } = await request.json() as { parent: string, name: string }
        if (!items.get(parent)?.folder) return status(404)
        if (childrenOf(parent).some(each => each.name === name)) return status(409)
        Object.assign(item, { parent, name })
        return json({ id: item.id })
      }
      if (!item || item.folder) return status(404)
      if (parts[2] === 'copy' && method === 'POST') {
        const { parent, name } = await request.json() as { parent: string, name: string }
        return json({ id: make(parent, name, false, item.bytes.slice()).id })
      }
      if (method === 'GET') return serve(item, request.headers.get('range'))
      if (method === 'DELETE') {
        items.delete(item.id)
        return status(204)
      }
    }
    if (parts[0] === 'uploads') {
      if (parts.length === 1 && method === 'POST') {
        const { parent, name, size } = await request.json() as { parent: string, name: string, size: number }
        if (!items.get(parent)?.folder) return status(404)
        const id = `u${nextId++}`
        uploads.set(id, { parent, name, size, bytes: new Uint8Array(size), received: 0 })
        state.begins++
        state.onBegin?.(state.begins)
        return json({ upload: id })
      }
      const upload = uploads.get(parts[1] ?? '')
      if (!upload) return status(404)
      if (parts.length === 2 && method === 'GET') return json({ received: upload.received })
      if (parts.length === 2 && method === 'PUT') return write(upload, request.headers.get('content-range'), request)
      if (parts.length === 2 && method === 'DELETE') {
        uploads.delete(parts[1]!)
        return status(204)
      }
      if (parts[2] === 'commit' && method === 'POST') {
        if (upload.received !== upload.size) return status(409)
        uploads.delete(parts[1]!)
        return json({ id: make(upload.parent, upload.name, false, upload.bytes).id })
      }
    }
    return status(400)
  }

  const fetch: PageFetch = async (request, jar) => {
    state.fetches++
    if (state.stall?.(request)) {
      state.stalled++
      return new Promise<Response>(() => {})
    }
    return jar.signedIn ? route(request) : status(401)
  }

  const pathOf = (item: Item): string => {
    const parent = item.parent ? items.get(item.parent) : undefined
    return parent && parent.id !== 'root' ? `${pathOf(parent)}/${item.name}` : item.name
  }

  const ensureDirs = (segments: string[]) => {
    let parent = 'root'
    for (const name of segments) {
      const found = childrenOf(parent).find(item => item.name === name && item.folder)
      parent = (found ?? make(parent, name, true)).id
    }
    return parent
  }

  return {
    fetch,
    state,
    /** Every file's path from the service's root, sorted. */
    files: () => [...items.values()].filter(item => !item.folder).map(pathOf).sort(),
    bytes: (path: string) => [...items.values()].find(item => !item.folder && pathOf(item) === path)?.bytes,
    seedFile: (path: string, bytes: Uint8Array) => {
      const segments = path.split('/').filter(Boolean)
      const name = segments.pop()
      if (!name) throw new Error('A seeded file needs a path.')
      return make(ensureDirs(segments), name, false, new Uint8Array(bytes)).id
    },
    uploads: () => uploads.size,
    /** Loses every unfinished upload, as a service that expired them. */
    forget: () => uploads.clear(),
  }
}

export type MemoryService = ReturnType<typeof createMemoryService>
