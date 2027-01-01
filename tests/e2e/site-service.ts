// The memory service as a web app of its own under /__site/, for the e2e server: its page, its sign-in window, its API
// over HTTP, and controls only the tests call. None of it gets the app's headers, since its pages are framed.
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ReadableStream as NodeStream } from 'node:stream/web'

import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'

import { createMemoryService } from '../fake/memory-service.ts'

const ROOT = '/__site'
const COOKIE = 'site-session'

const html = (title: string, body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>${body}</html>`

const SIGN_IN = html('Sign in', `<button id="sign-in" type="button">Sign in</button>
<script>
  document.getElementById('sign-in').addEventListener('click', async () => {
    await fetch('api/sign-in', { method: 'POST' })
    window.close()
  })
</script>`)

const FORWARDED = ['range', 'content-range', 'content-type']

export const createSiteService = () => {
  const service = createMemoryService()
  const sessions = new Set<string>()
  let release = () => {}
  /** How many uploads were kept but answered with an error, `null` while each gets its real answer. */
  let refused: number | null = null
  let releaseList = () => {}
  let listHeld: Promise<void> | null = null
  let listing = 0
  let listRefused: number | null = null

  const signedIn = (req: IncomingMessage) => sessions.has(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1] ?? '')

  const reply = (res: ServerResponse, status: number, body: string, type = 'text/html; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(body)
  }

  const hold = () => {
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    service.state.onWrite = () => held
  }

  const free = () => {
    service.state.onWrite = null
    release()
  }

  const holdList = () => {
    const held = new Promise<void>(resolve => {
      releaseList = resolve
    })
    listHeld = held
  }

  const freeList = () => {
    listHeld = null
    releaseList()
  }

  const controls: Record<string, (req: IncomingMessage) => unknown> = {
    'GET /state': () => ({
      files: service.files(),
      writes: service.state.writes,
      writing: service.state.writing,
      uploads: service.uploads(),
      reads: service.state.reads,
      refused,
      listing,
      listRefused,
    }),
    'POST /seed': async req => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const { path, body } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { path: string, body: string }
      service.seedFile(path, new TextEncoder().encode(body))
      return { ok: true }
    },
    'POST /sign-out': () => sessions.clear(),
    'POST /forget': () => service.forget(),
    'POST /hold': hold,
    'POST /release': free,
    'POST /refuse-commits': () => {
      refused = 0
    },
    'POST /hold-list': holdList,
    'POST /release-list': freeList,
    'POST /refuse-list': () => {
      listRefused = 0
    },
    'POST /allow-list': () => {
      listRefused = null
    },
  }

  const api = async (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (req.method === 'GET' && path.startsWith('/api/children')) {
      if (listHeld) {
        listing++
        try {
          await listHeld
        } finally {
          listing--
        }
      }
      if (listRefused !== null) {
        listRefused++
        return reply(res, 409, '')
      }
    }
    const headers = FORWARDED.flatMap(name => (typeof req.headers[name] === 'string' ? [[name, req.headers[name]] as [string, string]] : []))
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req) as ReadableStream<Uint8Array>
    const request = new Request(new URL(path, 'http://site.test'), { method: req.method, headers, body, duplex: 'half' } as RequestInit)
    const response = await service.fetch(request, { signedIn: signedIn(req) })
    if (refused !== null && path.endsWith('/commit')) {
      refused++
      return reply(res, 409, '')
    }
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' })
    if (!response.body) return void res.end()
    Readable.fromWeb(response.body as NodeStream<Uint8Array>).pipe(res)
  }

  /** Answers a request under /__site/ and resolves `true`, or resolves `false` for any other path. */
  return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!url.pathname.startsWith(`${ROOT}/`)) return false
    const path = url.pathname.slice(ROOT.length)
    if (path === '/app') reply(res, 200, html('Files', signedIn(req) ? '<p id="account">me</p>' : '<p>Signed out</p>'))
    else if (path === '/sign-in') reply(res, 200, SIGN_IN)
    else if (path === '/api/sign-in' && req.method === 'POST') {
      const token = randomUUID()
      sessions.add(token)
      res.writeHead(204, { 'set-cookie': `${COOKIE}=${token}; Path=${ROOT}/; HttpOnly; SameSite=Lax`, 'cache-control': 'no-store' })
      res.end()
    } else if (path.startsWith('/control/')) {
      const control = controls[`${req.method} ${path.slice('/control'.length)}`]
      if (!control) reply(res, 404, '')
      else reply(res, 200, JSON.stringify((await control(req)) ?? null), 'application/json')
    } else if (path.startsWith('/api/')) {
      await api(req, res, `${path}${url.search}`).catch(() => res.destroy())
    } else reply(res, 404, '')
    return true
  }
}
